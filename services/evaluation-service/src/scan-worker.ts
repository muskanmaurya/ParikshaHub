import {setTimeout as sleep} from 'node:timers/promises'
import {consume,once,supervise,log,scanQueue,PermanentFailure,systemClock,type Event} from '@parikshahub/shared'
import {z} from 'zod'
import type {AnswerSheet} from '../generated/client'
import {announce,bucket,db,decode,hash,recognize,storage,uuid} from './scan'

export async function activate(e:Event){
  if(e.producer!=='evaluation-service'||e.eventType!=='scan.sheet.stored'||e.schemaVersion!==1||
    !uuid.safeParse(e.aggregateId).success||e.payload.sheet!==e.aggregateId)throw new PermanentFailure('Invalid scan event')
  await db.$transaction(tx=>once(tx,scanQueue.queue,e,async t=>{
    await t.answerSheet.updateMany({where:{id:e.aggregateId!,state:'STORED'},data:{state:'QUEUED'}})
  }))
}

export async function claim(){
  const [job]=await db.$queryRaw<AnswerSheet[]>`
    UPDATE "AnswerSheet" SET state='PROCESSING',fence=gen_random_uuid(),attempts=attempts+1,
      due=now()+interval '30 seconds' WHERE id=(
        SELECT id FROM "AnswerSheet" WHERE state IN ('PROCESSING','QUEUED') AND due<=now()
        ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED
      ) RETURNING *`
  return job
}

export async function processSheet(job:AnswerSheet){
  const fields={sheet:job.id,correlationId:job.correlation,attempt:job.attempts}
  let answers:string[]|null=null
  let state='READY'
  try{
    if(job.attempts>4)throw Error('Lease limit')
    const stream=await storage.getObject(bucket,job.object)
    const parts:Buffer[]=[]
    let size=0
    for await(const b of stream){
      if((size+=b.length)>job.bytes)throw Error('Oversize')
      parts.push(b)
    }
    const data=Buffer.concat(parts)
    if(data.length!==job.bytes||hash(data)!==job.digest)throw Error('Integrity failure')
    answers=recognize(await decode(data))
    if(!answers)state='REVIEW'
  }catch{
    state=job.attempts>=4?'FAILED':'QUEUED'
    log.warn({...fields,state},'Scan read failed')
  }
  const now=systemClock.now()
  const due=new Date(now.getTime()+1000*2**Math.min(job.attempts,4)+Math.floor(Math.random()*250))
  return db.$transaction(async tx=>{
    const updated=await tx.$executeRaw`UPDATE "AnswerSheet" SET state=${state},answers=${answers?JSON.stringify(answers):null}::jsonb,
      due=${due},processed=${state==='QUEUED'?null:now}
      WHERE id=${job.id}::uuid AND fence=${job.fence}::uuid AND state='PROCESSING' AND due>now()`
    if(!updated)return false
    await tx.scanAudit.create({data:{sheet:job.id,action:state,correlation:job.correlation}})
    if(state==='READY')await announce(tx,job,'ready')
    return true
  })
}

async function main(){
  const stop=new AbortController()
  const concurrency=z.coerce.number().int().min(1).max(12).parse(process.env.SCAN_CONCURRENCY??3)
  for(const name of ['SIGTERM','SIGINT'])process.once(name,()=>{
    stop.abort()
    setTimeout(()=>process.exit(1),8500).unref()
  })
  async function work(){
    while(!stop.signal.aborted){
      try{
        const job=await claim()
        if(!job){await sleep(250);continue}
        if(await processSheet(job))log.info({sheet:job.id,correlationId:job.correlation,attempt:job.attempts},'Scan checkpoint')
      }catch{log.error('Scan processing unavailable');await sleep(1200)}
    }
  }
  await Promise.all([supervise(process.env.AMQP_URL!,stop.signal,(model,signal,fail)=>
    consume(model,{...scanQueue,prefetch:concurrency},activate,signal,fail)),...Array.from({length:concurrency},work)])
}
if(require.main===module)main().finally(()=>db.$disconnect())
