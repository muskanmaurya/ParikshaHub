import {Router,json} from 'express'
import {createHmac,timingSafeEqual} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {z} from 'zod'
import {db,Rejected,uuid} from './scan'
import {formula,paper} from './marks'
import {fact} from './marks'

const command=z.object({run:uuid,request:uuid,base:z.number().int().min(0),reason:z.string().trim().min(1).max(500),
  final:z.boolean(),keys:z.array(paper).length(3),roster:z.array(fact).max(500).optional()}).strict()
const examId=z.string().regex(/^[a-z0-9-]{1,80}$/)
const secret=()=>readFileSync('/app/scan-key/key','utf8')
const demo=(exam:string)=>exam.startsWith('synthetic-scan-merit-')
function ticket(id:string,candidate:string){
  return createHmac('sha256',secret()).update('explain:'+id+':'+candidate).digest('hex')
}
export const marks=Router()
marks.use('/review/marks',(_,res,next)=>{
  if(!res.locals.reviewer)return res.sendStatus(403)
  next()
})
const root='/review/marks/:exam'
marks.post(root,json({limit:'128kb'}),async(req,res)=>{
  const exam=examId.parse(req.params.exam)
  const c=command.parse(req.body)
  const response=await fetch('http://exam-service:4002/internal/scan-roster',{method:'POST',
    headers:{authorization:'Bearer '+secret(),'content-type':'application/json'},
    body:JSON.stringify({exam,run:c.run,take:500,facts:true}),signal:AbortSignal.timeout(8000)})
  if(!response.ok)throw new Rejected(response.status===409?409:503,'Full active roster unavailable')
  const rows=z.array(z.object({candidate:uuid,shift:z.number()}).passthrough()).min(1).parse(await response.json())
  const roster=z.array(fact).parse(c.roster??rows)
  if(rows.length!==roster.length||rows.some((r,i)=>r.candidate!==roster[i]!.candidate||r.shift!==roster[i]!.shift))
    throw new Rejected(422,'Supply the complete allocation in candidate ID order')
  const result=await db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${exam}))`
    const prior=await tx.calculation.findUnique({where:{request:c.request},include:{keys:{orderBy:{shift:'asc'}}}})
    if(prior){
      if(prior.exam!==exam||prior.run!==c.run||prior.version!==c.base+1||prior.reason!==c.reason||prior.final!==c.final||
        JSON.stringify(prior.keys.map(k=>k.choices))!==JSON.stringify(c.keys)||
        JSON.stringify(z.array(fact).parse(prior.roster))!==JSON.stringify(roster))throw new Rejected(409,'Conflicting request')
      return prior
    }
    const latest=await tx.calculation.findFirst({where:{exam},orderBy:{version:'desc'}})
    if((latest?.version??0)!==c.base||latest&&latest.run!==c.run||latest?.final&&!c.final)
      throw new Rejected(409,'Stale calculation base')
    if(latest)await tx.calculation.updateMany({where:{id:latest.id,state:{not:'COMPLETE'}},data:{state:'SUPERSEDED'}})
    return tx.calculation.create({data:{exam,run:c.run,request:c.request,version:c.base+1,
      reviewer:res.locals.reviewerId,reason:c.reason,final:c.final,formula,roster,
      total:roster.filter(r=>r.attendance==='PRESENT').length,correlation:res.locals.correlation,
      keys:{create:c.keys.map((choices,i)=>({shift:i+1,choices}))}}})
  })
  res.status(202).json({id:result.id,version:result.version})
})
const summary={id:true,version:true,state:true,total:true,done:true,reason:true,final:true,stats:true,error:true,formula:true}
marks.get(root,async(req,res)=>{
  const exam=examId.parse(req.params.exam)
  const latest=await db.calculation.findFirst({where:{exam},select:summary,orderBy:{version:'desc'}})
  const active=await db.calculation.findFirst({where:{exam,state:'COMPLETE'},select:summary,orderBy:{version:'desc'}})
  res.json({latest,active})
})
marks.post(root+'/:id/retry',async(req,res)=>{
  const result=await db.calculation.updateMany({where:{id:uuid.parse(req.params.id),exam:examId.parse(req.params.exam),
    state:{in:['BLOCKED','FAILED']}},data:{state:'QUEUED',due:new Date(),attempts:0,error:null}})
  res.sendStatus(result.count?202:409)
})
marks.get(root+'/:id',async(req,res)=>{
  const exam=examId.parse(req.params.exam),id=uuid.parse(req.params.id)
  const calc=await db.calculation.findFirstOrThrow({where:{id,exam,state:'COMPLETE'},
    select:{...summary,keys:{orderBy:{shift:'asc'}},merit:{orderBy:{rank:'asc'}},
      scores:{orderBy:{candidate:'asc'},include:{input:{select:{recognition:true,digest:true}}}}}})
  res.json({...calc,merit:calc.merit.map(m=>({...m,...demo(exam)?{ticket:ticket(id,m.candidate)}:{}}))})
})

// Sealed, service-only export. No roster dates or other candidates in individual explanations.
async function snapshot(id:string){
  const current=await db.calculation.findFirstOrThrow({where:{id,state:'COMPLETE',final:true},include:{
    merit:true,scores:{include:{input:true,paper:true}}}})
  const previous=await db.calculation.findFirst({where:{exam:current.exam,state:'COMPLETE',version:{lt:current.version}},
    orderBy:{version:'desc'},include:{merit:true,scores:{include:{paper:true}}}})
  if(!current.stats||current.total!==current.done||current.merit.length!==current.total||
    current.scores.length!==current.total)throw new Rejected(409,'Incomplete result')
  const rows=current.merit.map(({candidate,cents,rank})=>{
    const next=current.scores.find(s=>s.candidate===candidate)!
    const old=previous?.scores.find(s=>s.candidate===candidate)
    const before=previous?.merit.find(s=>s.candidate===candidate)
    const row={candidate,cents,rank}
    if(!previous||!old||!before)return {...row,explanation:{reason:current.reason}}
    const movement=cents-before.cents
    const changes=next.paper.choices.flatMap((after,i)=>after===old.paper.choices[i]?[]:[{
    question:i+1,before:old.paper.choices[i],after,response:next.input.responses[i],
    delta:(next.detail[i]!-old.detail[i]!)/4}])

    return {...row,explanation:{from:previous.version,to:current.version,reason:current.reason,changes,
      rawDelta:(next.quarters-old.quarters)/4,normalizedDelta:movement/100,
      normalizationDelta:(movement-25*(next.quarters-old.quarters))/100,
      method:'Recomputed shift and overall means and population standard deviations across all three papers.'}}
  })
  const latest=await db.calculation.findFirstOrThrow({where:{exam:current.exam},orderBy:{version:'desc'}})
  return {id,exam:current.exam,version:current.version,total:current.total,current:latest.id===id,rows}
}
marks.get('/internal/results/:id',async(req,res)=>{
  const token=Buffer.from(req.get('authorization')??'')
  const expected=Buffer.from('Bearer '+readFileSync('/app/pub-key/key','utf8'))
  if(token.length!==expected.length||!timingSafeEqual(token,expected))return res.sendStatus(403)
  res.json(await snapshot(uuid.parse(req.params.id)))
})
marks.get('/explanation/:id/:candidate',async(req,res)=>{
  const auth=await fetch('http://application-service:4001/me',{headers:{cookie:req.get('cookie')??''},signal:AbortSignal.timeout(4000)})
  if(!auth.ok||!(await auth.json()).admin)return res.sendStatus(403)
  const id=uuid.parse(req.params.id),candidate=uuid.parse(req.params.candidate)
  const actual=Buffer.from(req.get('x-demo-ticket')??''),expected=Buffer.from(ticket(id,candidate))
  if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return res.sendStatus(403)
  const row=(await snapshot(id)).rows.find(r=>r.candidate===candidate)
  if(!row)return res.sendStatus(404)
  res.json(row.explanation)
})
