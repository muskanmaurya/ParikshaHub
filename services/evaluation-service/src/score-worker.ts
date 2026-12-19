import {setTimeout as sleep} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import {consume,supervise,once,enqueue,log,PermanentFailure,scoringQueue,systemClock,type Event} from '@parikshahub/shared'
import {PrismaClient,type Calculation,type Prisma} from '../generated/client'
import {fact,formula,score,normalize,responses} from './marks'

export const db=new PrismaClient()

export async function receive(e:Event){
  if(e.eventType!=='scan.sheet.ready'||e.schemaVersion!==1||e.producer!=='evaluation-service'||
    !z.string().uuid().safeParse(e.aggregateId).success||e.payload.sheet!==e.aggregateId)
    throw new PermanentFailure('Invalid ready event')
  await db.$transaction(tx=>once(tx,scoringQueue.queue,e,async t=>{
    const s=await t.answerSheet.findUniqueOrThrow({where:{id:e.aggregateId!}})
    if(s.state!=='READY'||s.exam!==e.payload.exam||s.run!==e.payload.run||s.shift!==e.payload.shift)
      throw new PermanentFailure('Sheet mismatch')
    await t.scoreInput.createMany({data:[{sheet:s.id,digest:s.digest,responses:responses.parse(s.answers),
      event:e.eventId}],skipDuplicates:true})
  }))
}

export async function claim(){
  const [job]=await db.$queryRaw<Calculation[]>`
    UPDATE "Calculation" SET state='RUNNING',fence=gen_random_uuid(),attempts=attempts+1,
      due=now()+interval '30 seconds' WHERE id=(
        SELECT id FROM "Calculation" WHERE state IN ('QUEUED','RUNNING') AND due<=now()
        ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED
      ) RETURNING *`
  return job
}
export async function lock(tx:Prisma.TransactionClient,j:Calculation){
  const held=await tx.$executeRaw`UPDATE "Calculation" SET due=now()+interval '30 seconds'
    WHERE id=${j.id}::uuid AND state='RUNNING' AND fence=${j.fence}::uuid AND due>clock_timestamp()`
  if(!held)throw Error('Lost lease')
}
class Incomplete extends Error{}
async function calculate(j:Calculation,checkpoint?:()=>Promise<void>){
  if(j.attempts>4||j.formula!==formula)throw Error('Attempt or formula limit')
  const roster=z.array(fact).parse(j.roster)
  const present=roster.filter(f=>f.attendance==='PRESENT')
  if(roster.some(f=>f.attendance==='UNKNOWN')||present.some(f=>!f.birth)||
    ![1,2,3].every(s=>present.some(f=>f.shift===s)))throw new Incomplete('Missing attendance, birth date or shift')
  const sheets=await db.answerSheet.findMany({where:{exam:j.exam},include:{scoreInput:true},take:j.total+1})
  const byId=new Map(sheets.map(s=>[s.candidate,s]))
  if(sheets.length!==j.total||present.some(f=>{
    const s=byId.get(f.candidate)
    return !s||s.run!==j.run||s.shift!==f.shift||s.state!=='READY'||!s.scoreInput||s.digest!==s.scoreInput.digest
  }))throw new Incomplete('Waiting for complete, reconciled ready sheets')
  const keys=await db.paperKey.findMany({where:{calculation:j.id},orderBy:{shift:'asc'}})
  for(let start=j.done;start<present.length;start+=20){
    const data=present.slice(start,start+20).map(f=>{
      const sheet=byId.get(f.candidate)!
      return {calculation:j.id,candidate:f.candidate,shift:f.shift,sheet:sheet.id,
        ...score(sheet.scoreInput!.responses,keys[f.shift-1]!.choices)}
    })
    await db.$transaction(async tx=>{
      await lock(tx,j)
      await tx.rawScore.createMany({data})
      await tx.calculation.update({where:{id:j.id},data:{done:{increment:data.length}}})
    })
    await checkpoint?.()
  }
  const raw=await db.rawScore.findMany({where:{calculation:j.id}})
  if(raw.length!==j.total)throw Error('Incomplete scores')
  const births=new Map(present.map(f=>[f.candidate,f.birth!]))
  const {stats,merit}=normalize(raw.map(r=>({...r,birth:births.get(r.candidate)!})))
  await db.$transaction(async tx=>{
    await lock(tx,j)
    if(await tx.answerSheet.count({where:{exam:j.exam,run:j.run,state:'READY'}})!==j.total||
       await tx.answerSheet.count({where:{exam:j.exam}})!==j.total)throw new Incomplete('Roster changed')
    await tx.merit.createMany({data:merit.map(m=>({...m,calculation:j.id}))})
    await tx.calculation.update({where:{id:j.id},data:{state:'COMPLETE',stats,finished:systemClock.now(),error:null}})
    for(const kind of ['scoring','calculation']){
      const eventType='evaluation.'+kind+'.completed'
      await enqueue(tx,{eventType,eventId:randomUUID(),producer:'evaluation-service',schemaVersion:1,
        aggregateId:j.exam,aggregateVersion:j.version,correlationId:j.correlation,occurredAt:systemClock.now().toISOString(),
        payload:{exam:j.exam,run:j.run,calculation:j.id,keyVersion:j.version,formula:j.formula,expected:j.total,
          scored:raw.length,final:j.final,complete:true}},eventType+'.v1')
    }
  },{timeout:15000})
}
export async function processCampaign(j:Calculation,checkpoint?:()=>Promise<void>){
  const fields={calculation:j.id,correlationId:j.correlation,attempt:j.attempts}
  try{await calculate(j,checkpoint);log.info(fields,'Calculation complete')}
  catch(err){
    const blocked=err instanceof Incomplete
    const state=j.attempts<4?'QUEUED':blocked?'BLOCKED':'FAILED'
    const error=blocked?err.message:'Calculation failed'
    const due=new Date(Date.now()+1000*2**Math.min(4,j.attempts)+Math.floor(Math.random()*250))
    await db.calculation.updateMany({where:{id:j.id,state:'RUNNING',fence:j.fence},data:{state,error,due}})
    log.warn({...fields,state,error,type:err instanceof Error?err.name:'unknown'},'Calculation not sealed')
  }
}

async function main(){
  const stop=new AbortController()
  for(const name of ['SIGTERM','SIGINT'])process.once(name,()=>{
    stop.abort()
    setTimeout(()=>process.exit(1),8500).unref()
  })
  async function work(){
    while(!stop.signal.aborted){
      try{
        const j=await claim()
        if(j)await processCampaign(j)
        else await sleep(350)
      }catch{log.error('Scoring store unavailable');await sleep(1500)}
    }
  }
  await Promise.all([work(),supervise(process.env.AMQP_URL!,stop.signal,(model,signal,fail)=>
    consume(model,{...scoringQueue,prefetch:8},receive,signal,fail))])
}
if(require.main===module)main().finally(()=>db.$disconnect())
