import {PrismaClient,type Prisma} from '../generated/client'
import {randomUUID} from 'node:crypto'
import {enqueue, type Event, PermanentFailure} from '@parikshahub/shared'
import {z} from 'zod'
import {algorithm} from './algorithm'

export const db=new PrismaClient()
export const demo='board-demo'
export type Tx=Prisma.TransactionClient
export async function seed(exam=demo){
  await db.examination.upsert({where:{id:exam},update:{},create:{id:exam}})
  await db.$executeRaw`INSERT INTO "Centre"(exam,code,district,capacity,ground,scribes)
    SELECT ${exam},i,1+(i-1)/15,700,90,30 FROM generate_series(1,450) i ON CONFLICT DO NOTHING`
}
const payload=z.object({
  exam:z.string().min(1),application:z.string().uuid(),candidate:z.string().uuid(),
  preferences:z.array(z.number().int().min(1).max(30)).length(3).refine(a=>new Set(a).size===3),
  ground:z.boolean(),scribe:z.boolean(),submitted:z.string().datetime(),qualified:z.string().datetime(),
  stage:z.enum(['PAID','WAIVED'])
})
export async function project(tx:Tx,event:Event){
  const parsed=payload.safeParse(event.payload)
  if(!parsed.success || event.eventType!=='eligibility.confirmed'||event.producer!=='application-service'||
     parsed.data.application!==event.aggregateId||!event.aggregateVersion)
    throw new PermanentFailure('Invalid eligibility snapshot')
  const a=parsed.data
  const changed=await tx.$executeRaw`INSERT INTO "Eligible"
    (exam,application,candidate,submitted,qualified,version,stage,preferences,ground,scribe)
    VALUES (${a.exam},${a.application}::uuid,${a.candidate}::uuid,${new Date(a.submitted)},${new Date(a.qualified)},
      ${event.aggregateVersion},${a.stage},${a.preferences}::int[],${a.ground},${a.scribe})
    ON CONFLICT(exam,application) DO UPDATE SET submitted=excluded.submitted,qualified=excluded.qualified,
      version=excluded.version,stage=excluded.stage,preferences=excluded.preferences,
      ground=excluded.ground,scribe=excluded.scribe
    WHERE "Eligible".version<excluded.version AND "Eligible".candidate=excluded.candidate`
  if(changed)await tx.examination.update({where:{id:a.exam},data:{revision:{increment:1}}})
}
export async function eventForRun(tx:Tx,r:{id:string,exam:string,version:number,correlation:string},kind:'requested'|'completed',output?:string){
  await enqueue(tx,{eventId:randomUUID(),producer:'exam-service',eventType:'exam.allocation.'+kind,
    schemaVersion:1,occurredAt:new Date().toISOString(),aggregateId:r.exam,aggregateVersion:r.version,
    correlationId:r.correlation,payload:{exam:r.exam,run:r.id,version:r.version,...(output?{output}:{})}
  },'exam.allocation.'+kind+'.v1')
}
export async function trigger(exam:string,request:string,correlation:string){
  return db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "Examination" WHERE id=${exam} FOR UPDATE`
    const owner=await tx.examination.findUniqueOrThrow({where:{id:exam}})
    const prior=await tx.allocationRun.findUnique({where:{exam_request:{exam,request}}})
    if(prior)return prior
    const last=await tx.allocationRun.findFirst({where:{exam},orderBy:{version:'desc'}})
    if(last&&['QUEUED','READY','RUNNING'].includes(last.state))throw Error('Busy')
    const run=await tx.allocationRun.create({data:{exam,request,correlation,version:(last?.version??0)+1,
      algorithm,revision:owner.revision}})
    await tx.$executeRaw`INSERT INTO "Inventory"(run,slot,district,capacity,ground,scribes)
      SELECT ${run.id}::uuid,code*10+s,district,capacity,ground,scribes FROM "Centre"
      CROSS JOIN generate_series(1,3) s WHERE exam=${exam}`
    await eventForRun(tx,run,'requested')
    return run
  })
}
