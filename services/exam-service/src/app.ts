import express, {type ErrorRequestHandler} from 'express'
import { z } from 'zod'
import { createApp } from '@parikshahub/shared'
import { db, demo, trigger } from './db'

export const app=createApp('exam-service',()=>db.$queryRaw`SELECT 1`)
export const disconnect=()=>db.$disconnect()
const api=express.Router()
const uuid=z.string().uuid()
api.use(async(req,res,next)=>{
  res.set('Cache-Control','no-store')
  if(req.method!=='GET'&&req.get('x-portal')!=='1')return res.sendStatus(403)
  const auth=await fetch('http://application-service:4001/me',{
    headers:{cookie:req.get('cookie')??''},signal:AbortSignal.timeout(3500)})
  if(!auth.ok)return res.sendStatus(auth.status===401?401:503)
  const user=z.object({id:uuid,admin:z.boolean()}).parse(await auth.json())
  if(req.path!=='/mine'&&!user.admin)return res.sendStatus(403)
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
const root='/admin/:exam'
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
