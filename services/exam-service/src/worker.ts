import { allocationQueue, eligibilityQueue, consume, log, once, PermanentFailure, supervise } from '@parikshahub/shared'
import { setTimeout as sleep } from 'node:timers/promises'
import { allocate, type Applicant } from './algorithm'
import { db, eventForRun, project } from './db'
import type { AllocationRun } from '../generated/client'

const stop=new AbortController()
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{
  stop.abort()
  setTimeout(()=>process.exit(1),8500).unref()
})
function subscribe(config:typeof allocationQueue){
  return supervise(process.env.AMQP_URL!,stop.signal,(model,signal,fail)=>
    consume(model,config,async event=>{
      await db.$transaction(tx=>once(tx,config.queue,event,async t=>{
        if(config===eligibilityQueue)return project(t,event)
        const run=event.payload.run
        if(event.producer!=='exam-service'||event.eventType!=='exam.allocation.requested'||typeof run!=='string')
          throw new PermanentFailure('Invalid job')
        await t.allocationRun.updateMany({where:{id:run,state:'QUEUED'},data:{state:'READY'}})
      }))
    },signal,fail))
}

const chunk=15000
async function run(r:AllocationRun){
  const start=performance.now()
  const fence={id:r.id,attempt:r.attempt,state:'RUNNING'}
  async function renew(){
    if(stop.signal.aborted) throw Error('Interrupted')
    const result=await db.allocationRun.updateMany({where:fence,data:{lease:new Date(Date.now()+120000)}})
    if(!result.count)throw Error('Lease superseded')
  }
  const slots=await db.inventory.findMany({where:{run:r.id}})
  const rows:Applicant[]=[]
  let cursor='00000000-0000-0000-0000-000000000000'
  for(;;){
    await renew()
    const [part]=await db.$queryRaw<{data:string|null}[]>`SELECT json_agg(json_build_array(
      application,candidate,(extract(epoch from submitted)*1000)::bigint,(extract(epoch from qualified)*1000)::bigint,
      preferences,ground,scribe,version,stage) ORDER BY application)::text AS data
      FROM (SELECT * FROM "Eligible" WHERE exam=${r.exam} AND application>${cursor}::uuid
      ORDER BY application LIMIT ${chunk}) b`
    if(!part?.data)break
    const batch:Applicant[]=JSON.parse(part.data)
    rows.push(...batch)
    cursor=batch[batch.length-1]![0]
    if(batch.length<chunk)break
  }
  if(!rows.length)throw Error('No eligible candidates')
  const loaded=performance.now()
  const result=allocate(rows,slots)
  const computed=performance.now()
  log.info({run:r.id,correlationId:r.correlation,count:rows.length,allocated:result.allocated},'Computed')
  const reasons=['NO_COMPATIBLE_SEAT','PREFERENCE_1','PREFERENCE_2','PREFERENCE_3','FALLBACK']
  for(let i=0;i<rows.length;i+=chunk){
    await renew()
    const data=JSON.stringify(rows.slice(i,i+chunk).map((a,j)=>{
      const code=result.codes[i+j]!
      return {snapshot:a,slot:code?Math.floor(code/2048):null,seat:code?code%2048:null,reason:reasons[result.ranks[i+j]!]}
    }))
    const written=await db.$executeRaw`INSERT INTO "Decision"
      (run,attempt,candidate,application,snapshot,slot,seat,capacity,ground,scribes,reason)
      SELECT ${r.id}::uuid,${r.attempt},(d.snapshot->>1)::uuid,(d.snapshot->>0)::uuid,d.snapshot,
        d.slot,d.seat,s.capacity,s.ground,s.scribes,d.reason
      FROM jsonb_to_recordset(${data}::jsonb) AS d(snapshot jsonb,slot int,seat int,reason text)
      LEFT JOIN "Inventory" s ON s.run=${r.id}::uuid AND s.slot=d.slot`
    if(written!==Math.min(chunk,rows.length-i))throw Error('Incomplete batch')
  }
  const metrics={readMs:Math.round(loaded-start),algorithmMs:Math.round(computed-loaded),
    persistMs:Math.round(performance.now()-computed),peakRssKiB:process.resourceUsage().maxRSS}
  await db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "Examination" WHERE id=${r.exam} FOR UPDATE`
    const owner=await tx.examination.findUniqueOrThrow({where:{id:r.exam}})
    if(owner.revision!==r.revision)throw Error('Inputs changed')
    const complete=result.allocated===rows.length
    const state=complete?'COMPLETED':'INCOMPLETE'
    const updated=await tx.allocationRun.updateMany({where:fence,data:{state,total:rows.length,allocated:result.allocated,
      finished:new Date(),lease:null,input:result.input,output:result.output,metrics,error:null}})
    if(!updated.count)throw Error('Lease superseded')
    if(complete){
      await tx.examination.update({where:{id:r.exam},data:{active:r.id}})
      await eventForRun(tx,r,'completed',result.output)
    }
  })
  log.info({run:r.id,correlationId:r.correlation,...metrics},'Finished')
}
async function jobs(){
  while(!stop.signal.aborted){
    try{
      await db.$executeRaw`UPDATE "AllocationRun" SET state='FAILED',error='Retry limit',finished=now()
        WHERE state='RUNNING' AND lease<now() AND attempt>=3`
      const [r]=await db.$queryRaw<AllocationRun[]>`UPDATE "AllocationRun" SET state='RUNNING',
        attempt=attempt+1,started=now(),lease=now()+interval '120 seconds'
        WHERE id=(SELECT id FROM "AllocationRun" WHERE state='READY' OR
          (state='RUNNING' AND lease<now() AND attempt<3) ORDER BY created LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`
      if(!r){await sleep(500);continue}
      try{await run(r)}
      catch(error){
        const reason=error instanceof Error?error.message:'Unknown'
        log.error({run:r.id,correlationId:r.correlation,reason:reason.slice(-350)},'Allocation error')
        const failed=r.attempt>=3 || ['Inputs changed','No eligible candidates'].includes(reason)
        await db.allocationRun.updateMany({where:{id:r.id,state:'RUNNING',attempt:r.attempt},
          data:{state:failed?'FAILED':'RUNNING',lease:new Date(Date.now()+2000*r.attempt),
            error:failed&&reason.length<60?reason:'Worker interrupted or storage failure',finished:failed?new Date():null}})
      }
    }catch{log.error('Job store unavailable');await sleep(2000)}
  }
}
Promise.all([subscribe(eligibilityQueue),subscribe(allocationQueue),jobs()]).finally(()=>db.$disconnect())
