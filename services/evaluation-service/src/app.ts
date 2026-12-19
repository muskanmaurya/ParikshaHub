import {marks} from './score-api'
import express,{type ErrorRequestHandler} from 'express'
import {timingSafeEqual,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {z} from 'zod'
import {createApp} from '@parikshahub/shared'
import {db,uuid,identity,manifest,roster,accept,register,hash,generate,Rejected} from './scan'

export const app=createApp('evaluation-service',()=>db.$queryRaw`SELECT 1`)
export const disconnect=()=>db.$disconnect()
const api=express.Router()
const json=express.json({limit:'150kb'})
api.use(async(req,res,next)=>{
  res.set('Cache-Control','no-store')
  res.locals.correlation=res.get('x-correlation-id')
  if(req.path.toLowerCase().startsWith('/review/')){
    if(req.get('x-portal')!=='1')return res.sendStatus(403)
    const auth=await fetch('http://application-service:4001/me',{headers:{cookie:req.get('cookie')??''},
      signal:AbortSignal.timeout(4000)})
    if(!auth.ok)return res.sendStatus(auth.status===401?401:503)
    const user=await auth.json()
    if(user.admin!==true)return res.sendStatus(403)
    res.locals.reviewer=true
    res.locals.reviewerId=user.id
  }
  next()
})
api.use(marks)
api.post('/review/plan',json,async(req,res)=>{
  const {exam,run,count}=identity.extend({count:z.number().int().min(2).max(100)}).strict().parse(req.body)
  if(!res.locals.reviewer||!exam.startsWith('synthetic-scan-'))return res.sendStatus(403)
  const rows=await roster(exam,run,count)
  if(rows.length!==count)return res.sendStatus(409)
  const images:string[]=[],sheets=[]
  for(const row of rows){
    const image=await generate(row.candidate,row.shift)
    images.push(image.toString('base64'))
    sheets.push({...row,digest:hash(image)})
  }
  res.json({manifest:{exam,run,id:randomUUID(),sheets},images})
})
const base=['/hubs/:hub/batches/:batch','/review/hubs/:hub/batches/:batch']
api.use(base,async(req,res,next)=>{
  const hub=z.string().regex(/^hub-([1-9]|[12][0-9]|30)$/).parse(req.params.hub)
  const batch=uuid.parse(req.params.batch)
  if(!res.locals.reviewer){
    const expected=Buffer.from('Bearer '+readFileSync('/app/scan-hubs/'+hub,'utf8'))
    const token=Buffer.from(req.get('authorization')??'')
    if(token.length!==expected.length||!timingSafeEqual(token,expected))return res.sendStatus(401)
  }
  if(!(await db.scanHub.findFirst({where:{id:hub,enabled:true}})))return res.sendStatus(403)
  res.locals.stamp={hub,batch,correlation:res.locals.correlation}
  if(req.method!=='POST'&&!res.locals.reviewer&&!await db.scanAudit.findFirst({
    where:{hub,batch,action:{in:['OPEN','RESUME','REPLAY']}}}))return res.sendStatus(403)
  next()
})
api.post(base,json,async(req,res)=>{
  const m=manifest.parse(req.body)
  if(m.id!==res.locals.stamp.batch)throw new Rejected(409,'Batch mismatch')
  res.json(await register(m,res.locals.stamp))
})
api.put(base.map(p=>p+'/:candidate'),express.raw({type:'image/png',limit:'256kb'}),async(req,res)=>{
  const candidate=uuid.parse(req.params.candidate)
  res.locals.candidate=candidate
  if(!Buffer.isBuffer(req.body))throw new Rejected(415,'PNG required')
  res.json(await accept(res.locals.stamp,candidate,req.body))
})
api.get(base,async(_,res)=>{
  const {batch}=res.locals.stamp
  const b=await db.scanBatch.findUniqueOrThrow({where:{id:batch},include:{
    receipts:{select:{record:{select:{candidate:true,state:true}}}}}})
  const records=b.receipts.map(r=>r.record)
  const count=(state:string)=>records.filter(r=>r.state===state).length
  const actions=await db.scanAudit.groupBy({by:['action'],where:{batch},_count:true})
  const stats=Object.fromEntries(actions.map(a=>[a.action,a._count]))
  res.json({total:b.total,accepted:b.accepted,completed:b.completed,received:records.map(s=>s.candidate),
    ready:count('READY'),failed:count('FAILED'),review:count('REVIEW'),duplicates:stats.DUPLICATE??0,
    conflicts:stats.CONFLICT??0,rejected:stats.REJECT??0,resumes:stats.RESUME??0,interruptions:stats.INTERRUPTED??0})
})
const errors:ErrorRequestHandler=async(err,req,res,next)=>{
  if(res.headersSent)return next(err)
  const status=err instanceof Rejected?err.status:err instanceof z.ZodError||err.status===400?400:
    err.status===413?413:err.code==='P2025'?404:503
  if(res.locals.stamp){
    try{
      await db.scanAudit.create({data:{...res.locals.stamp,candidate:res.locals.candidate,
        action:req.aborted?'INTERRUPTED':status===409?'CONFLICT':status===503?'UNAVAILABLE':'REJECT'}})
    }catch{res.locals.log.error('Scan audit unavailable')}
  }
  if(status===503)res.locals.log.error({type:err.name},'Ingestion unavailable')
  res.status(status).json({error:err instanceof Rejected?err.message:status===503?'Service unavailable':'Invalid request'})
}
api.use(errors)
app.use(api)
