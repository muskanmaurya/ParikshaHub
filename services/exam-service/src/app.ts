import {bucket,storage,sha,reconcileDemo} from './cards'
import express, {type ErrorRequestHandler} from 'express'
import { z } from 'zod'
import { createApp } from '@parikshahub/shared'
import {randomUUID,timingSafeEqual} from 'node:crypto'
import {readFileSync} from 'node:fs'
import { db, demo, trigger, seed } from './db'

export const app=createApp('exam-service',()=>db.$queryRaw`SELECT 1`)
export const disconnect=()=>db.$disconnect()
const api=express.Router()
const uuid=z.string().uuid()
const reader=storage('card-read')
api.get('/verify/:token',async(req,res)=>{
  res.set('Cache-Control','no-store')
  const token=req.params.token
  if(!/^[\w-]{24}$/.test(token))return res.status(404).json({valid:false})
  const [card]=await db.$queryRaw`SELECT 1 FROM "AdmitCard" d JOIN "CardCampaign" c ON c.run=d.run
    JOIN "Examination" e ON e.active=d.run JOIN "AllocationRun" a ON a.id=d.run
    WHERE d.token=${token} AND d.invalidated IS NULL AND c.state<>'INVALIDATED' AND a.state='COMPLETED'` as unknown[]
  res.status(card?200:404).json({valid:!!card})
})
api.post('/internal/scan-roster',express.json({limit:'48kb'}),async(req,res)=>{
  const token=Buffer.from(req.get('authorization')??'')
  const secret=Buffer.from('Bearer '+readFileSync('/app/scan-key/key','utf8'))
  if(token.length!==secret.length||!timingSafeEqual(token,secret))return res.sendStatus(403)
  const {exam,run,take,ids,facts}=z.object({facts:z.boolean().optional(),ids:z.array(uuid).min(1).max(500).optional(),exam:z.string().min(1).max(80),run:uuid,take:z.number().int().min(1).max(500)}).strict().parse(req.body)
  const a=await db.allocationRun.findFirst({where:{id:run,exam,state:'COMPLETED',owner:{active:run}}})
  if(!a)return res.sendStatus(409)
  const rows=await db.decision.findMany({where:{run,attempt:a.attempt,slot:{not:null},candidate:ids?{in:ids}:undefined},
    orderBy:{candidate:'asc'},take,select:{candidate:true,slot:true}})
  if(facts&&a.allocated!==rows.length)return res.sendStatus(409)
  res.json(rows.map((r,i)=>({candidate:r.candidate,shift:r.slot!%10,
    ...(facts&&exam.startsWith('synthetic-scan-merit-')?{
      birth:new Date(Date.UTC(1990+i%10,i%12,1)).toISOString().slice(0,10),attendance:'PRESENT'
    }:{})})))
})
api.use(async(req,res,next)=>{
  res.set('Cache-Control','no-store')
  if(req.method!=='GET'&&req.get('x-portal')!=='1')return res.sendStatus(403)
  const auth=await fetch('http://application-service:4001/me',{
    headers:{cookie:req.get('cookie')??''},signal:AbortSignal.timeout(3500)})
  if(!auth.ok)return res.sendStatus(auth.status===401?401:503)
  const user=z.object({id:uuid,admin:z.boolean()}).parse(await auth.json())
  if(!['/mine','/mine/card','/mine/card/download'].includes(req.path)&&!user.admin)return res.sendStatus(403)
  res.locals.user=user
  next()
})
api.use(express.json({limit:'4kb'}))
api.get('/mine',async(_,res)=>{
  const exam=await db.examination.findUniqueOrThrow({where:{id:demo}})
  const candidate:string=res.locals.user.id
  const latest=await db.allocationRun.findFirst({where:{exam:demo},orderBy:{version:'desc'}})
  const active=exam.active?await db.allocationRun.findUnique({where:{id:exam.active}}):null
  const lookup=(r:NonNullable<typeof latest>)=>db.decision.findUnique({
    where:{run_attempt_candidate:{run:r.id,attempt:r.attempt,candidate}},include:{inventory:true}})
  if(active){
    const d=await lookup(active)
    if(d?.slot)return res.json({state:'Allocated',centre:Math.floor(d.slot/10),district:d.inventory!.district,
      shift:d.slot%10,seat:d.seat,version:active.version})
  }
  if(latest?.state==='INCOMPLETE'){
    const d=await lookup(latest)
    if(d)return res.json({state:d.slot?'Awaiting allocation':'Unallocated'})
  }
  res.json({state:latest&&['READY','RUNNING','QUEUED'].includes(latest.state)?'Allocation in progress':'Awaiting allocation'})
})
async function mine(candidate:string){
  const [card]=await db.$queryRaw<{run:string,version:number,token:string,object:string,start:number,bytes:number,digest:string,invalidated:Date|null}[]>`
    SELECT d.run,a.version,d.token,j.object,d.start,d.bytes,d.digest,d.invalidated FROM "AdmitCard" d
    JOIN "CardJob" j ON j.run=d.run AND j.part=d.part JOIN "CardCampaign" c ON c.run=d.run
    JOIN "Examination" e ON e.active=d.run JOIN "AllocationRun" a ON a.id=d.run
    WHERE e.id=${demo} AND d.candidate=${candidate}::uuid AND c.state<>'INVALIDATED' AND a.state='COMPLETED'`
  return card
}
api.get('/mine/card',async(_,res)=>{
  const candidate=res.locals.user.id
  const card=await mine(candidate)
  if(card)return res.json(card.invalidated?{state:'INVALIDATED'}:
    {state:'READY',version:card.version,sha256:card.digest,bytes:card.bytes})
  const [job]=await db.$queryRaw<{state:string}[]>`SELECT j.state FROM "CardJob" j
    JOIN "Examination" e ON e.active=j.run JOIN "Decision" d ON d.run=e.active
    JOIN "AllocationRun" a ON a.id=d.run AND a.attempt=d.attempt
    WHERE e.id=${demo} AND d.candidate=${candidate}::uuid AND d.candidate BETWEEN j.first AND j.last`
  res.status(202).json({state:job?.state??'AWAITING'})
})
api.get('/mine/card/download',async(_,res)=>{
  const candidate=res.locals.user.id
  const card=await mine(candidate)
  if(!card)return res.status(202).json({state:'AWAITING'})
  if(card.invalidated)return res.sendStatus(410)
  const stream=await reader.getPartialObject(bucket,card.object,card.start,card.bytes)
  const chunks:Buffer[]=[]
  for await(const piece of stream)chunks.push(piece)
  const bytes=Buffer.concat(chunks)
  if(bytes.length!==card.bytes||sha(bytes)!==card.digest)return res.sendStatus(503)
  const check=await mine(candidate)
  if(!check||check.token!==card.token||check.invalidated)return res.sendStatus(410)
  res.set('X-Content-Type-Options','nosniff').attachment('ParikshaHub-v'+card.version+'.pdf').type('application/pdf').send(bytes)
})

const demoId=(kind:number,i:number)=>'00000000-0000-4000-800'+kind+'-'+String(i+1).padStart(12,'0')
// Reviewer-only fixture. Use the normal allocation worker without producing demo cards.
api.post('/admin/scan-fixtures',async(req,res)=>{
  const {count,merit,linkDemo}=z.object({linkDemo:z.boolean().optional(),merit:z.boolean().optional(),count:z.number().int().min(2).max(500)}).strict().parse(req.body)
  if(merit&&count!==60)return res.sendStatus(400)
  let demoUser:string|undefined
  if(merit&&linkDemo){
    const r=await fetch('http://application-service:4001/admin/demo-candidate',{headers:{cookie:req.get('cookie')??''},signal:AbortSignal.timeout(4000)})
    if(!r.ok)return res.sendStatus(503)
    demoUser=uuid.parse((await r.json()).id)
  }
  const exam=(merit?'synthetic-scan-merit-':'synthetic-scan-')+randomUUID()
  await seed(exam)
  if(merit)await db.centre.update({where:{exam_code:{exam,code:1}},data:{scribes:20}})
  await db.eligible.createMany({data:Array.from({length:count},(_,i)=>({
    exam,candidate:i===0&&demoUser?demoUser:merit?demoId(1,i):randomUUID(),application:merit?demoId(2,i):randomUUID(),version:1,submitted:new Date(0),
    qualified:new Date(1),preferences:merit?[1,2,3]:[1+i%30,1+(i+1)%30,1+(i+2)%30],ground:!!merit,scribe:!!merit,stage:'PAID'
  }))})
  const run=await trigger(exam,randomUUID(),res.get('x-correlation-id')!)
  res.status(202).json({exam,run:run.id})
})
const root='/admin/:exam'
api.get(root+'/cards',async(req,res)=>{
  const [c]=await db.$queryRaw`SELECT a.version,c.run,c.state,c.expected,c.ready,c.failed,
    coalesce(sum(j.size) FILTER(WHERE j.state='PROCESSING'),0)::int processing
    FROM "CardCampaign" c JOIN "Examination" e ON e.active=c.run
    JOIN "AllocationRun" a ON a.id=c.run LEFT JOIN "CardJob" j ON j.run=c.run
    WHERE e.id=${z.string().parse(req.params.exam)} GROUP BY c.run,a.version` as unknown[]
  res.json(c??null)
})
api.post(root+'/cards',async(req,res)=>{
  if(req.params.exam!==demo)return res.sendStatus(403)
  z.object({}).strict().parse(req.body)
  await reconcileDemo()
  await db.$transaction(async tx=>{
    const [exam]=await tx.$queryRaw<{active:string|null}[]>`SELECT active FROM "Examination" WHERE id=${demo} FOR UPDATE`
    if(!exam?.active)return
    const run=exam.active
    // Lock outstanding jobs before adjusting their shared failure counter.
    await tx.$queryRaw`SELECT part FROM "CardJob" WHERE run=${run}::uuid AND state IN ('FAILED','PROCESSING') ORDER BY part FOR UPDATE`
    await tx.cardJob.updateMany({where:{run,state:'FAILED'},data:{state:'URGENT',due:new Date(),attempts:0,fence:null}})
    await tx.cardCampaign.updateMany({where:{run,failed:{gt:0}},data:{failed:0,state:'GENERATING',finished:null}})
  })
  res.sendStatus(202)
})
api.get(root,async(req,res)=>{
  const exam=z.string().min(1).parse(req.params.exam)
  const owner=await db.examination.findUniqueOrThrow({where:{id:exam}})
  const centres=await db.centre.findMany({where:{exam},orderBy:{code:'asc'}})
  const eligible=await db.eligible.count({where:{exam}})
  const runs=await db.allocationRun.findMany({where:{exam},orderBy:{version:'desc'},take:10})
  const active=owner.active?await db.allocationRun.findUniqueOrThrow({where:{id:owner.active}}):null
  const usage=active?await db.$queryRaw<{code:number,used:number,capacity:number}[]>`
    SELECT i.slot/10 AS code,sum(coalesce(u.n,0))::int AS used,sum(i.capacity)::int AS capacity
    FROM "Inventory" i LEFT JOIN (SELECT slot,count(*) n FROM "Decision"
      WHERE run=${active.id}::uuid AND attempt=${active.attempt} GROUP BY slot) u ON u.slot=i.slot
    WHERE i.run=${active.id}::uuid GROUP BY i.slot/10 ORDER BY code`:[]
  res.json({eligible,centres,capacity:centres.reduce((n,c)=>n+3*c.capacity,0),active,usage,runs})
})
api.put(root+'/centres/:code',async(req,res)=>{
  const exam=z.string().min(1).parse(req.params.exam),code=z.coerce.number().int().min(1).max(450).parse(req.params.code)
  const data=z.object({capacity:z.number().int().min(200).max(1200),ground:z.number().int().min(0),
    scribes:z.number().int().min(0)}).strict().refine(v=>v.scribes<=v.ground&&v.ground<=v.capacity).parse(req.body)
  await db.$transaction([
    db.examination.update({where:{id:exam},data:{revision:{increment:1}}}),
    db.centre.update({where:{exam_code:{exam,code}},data})])
  res.sendStatus(204)
})
api.post(root+'/runs',async(req,res)=>{
  const {request}=z.object({request:uuid}).strict().parse(req.body)
  res.status(202).json(await trigger(z.string().min(1).parse(req.params.exam),request,res.get('x-correlation-id')!))
})
api.get(root+'/runs/:id',async(req,res)=>{
  res.json(await db.allocationRun.findFirstOrThrow({where:{exam:z.string().min(1).parse(req.params.exam),id:uuid.parse(req.params.id)}}))
})
api.get(root+'/runs/:id/decisions',async(req,res)=>{
  const r=await db.allocationRun.findFirstOrThrow({where:{exam:z.string().min(1).parse(req.params.exam),id:uuid.parse(req.params.id)}})
  if(!['INCOMPLETE','COMPLETED'].includes(r.state))return res.sendStatus(409)
  const q=z.object({candidate:uuid.optional(),unallocated:z.literal('1').optional(),after:uuid.optional()}).parse(req.query)
  res.json(await db.decision.findMany({where:{run:r.id,attempt:r.attempt,slot:q.unallocated?null:undefined,
    candidate:q.candidate??(q.after?{gt:q.after}:undefined)},take:50,orderBy:{candidate:'asc'},
    select:{candidate:true,application:true,slot:true,seat:true,reason:true}}))
})
const errors:ErrorRequestHandler=(err,req,res,next)=>{
  if(res.headersSent)return next(err)
  if(err instanceof z.ZodError||err.status===400)return res.sendStatus(400)
  if(err.code==='P2025')return res.sendStatus(404)
  if(err.message==='Busy'||err.code==='P2002')return res.status(409).json({error:'An allocation is already in progress.'})
  res.locals.log.error({type:err.name},'Allocation request failed')
  res.sendStatus(503)
}
api.use(errors)
app.use(api)
