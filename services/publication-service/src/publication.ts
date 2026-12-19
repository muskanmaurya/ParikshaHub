import {readFileSync} from 'node:fs'
import {PrismaClient} from '../generated/client'
import {once,resultQueue,PermanentFailure,type Event,type Clock} from '@parikshahub/shared'
import {z} from 'zod'

export const db=new PrismaClient()
const uuid=z.string().uuid()
const snapshot=z.object({id:uuid,exam:z.string().min(1),total:z.number().int().positive().max(500),
  version:z.number().int().positive(),current:z.boolean(),rows:z.array(z.object({
    candidate:uuid,cents:z.number().int(),rank:z.number().int().positive(),
    explanation:z.object({reason:z.string(),from:z.number().optional(),to:z.number().optional(),
      rawDelta:z.number().optional(),normalizedDelta:z.number().optional(),normalizationDelta:z.number().optional(),
      method:z.string().optional(),changes:z.array(z.object({question:z.number(),before:z.string(),after:z.string(),
        response:z.string(),delta:z.number()})).optional()})
  }))})
export async function fetchEdition(id:string){
  const r=await fetch('http://evaluation-service:4003/internal/results/'+uuid.parse(id),{
    headers:{authorization:'Bearer '+readFileSync('/app/pub-key/key','utf8')},signal:AbortSignal.timeout(8000)})
  if(!r.ok)throw Error('Snapshot unavailable')
  const s=snapshot.parse(await r.json())
  if(s.id!==id||s.rows.length!==s.total||new Set(s.rows.map(x=>x.candidate)).size!==s.total||
    new Set(s.rows.map(x=>x.rank)).size!==s.total||s.rows.some(x=>x.rank>s.total))throw Error('Invalid snapshot')
  return s
}
export async function project(e:Event){
  if(e.producer!=='evaluation-service'||e.schemaVersion!==1)throw new PermanentFailure('Invalid producer')
  if(e.eventType==='evaluation.scoring.completed'||e.payload.final===false)return
  if(e.eventType!=='evaluation.calculation.completed'||e.payload.complete!==true||e.payload.final!==true||
    e.payload.scored!==e.payload.expected)throw new PermanentFailure('Incomplete calculation')
  const s=await fetchEdition(uuid.parse(e.payload.calculation))
  if(e.aggregateId!==s.exam||e.aggregateVersion!==s.version||e.payload.expected!==s.total||
    e.payload.keyVersion!==s.version||e.payload.exam!==s.exam)throw new PermanentFailure('Version mismatch')
  await db.$transaction(tx=>once(tx,resultQueue.queue,e,async t=>{
    const inserted=await t.edition.createMany({data:[{id:s.id,version:s.version,exam:s.exam,total:s.total}],skipDuplicates:true})
    if(inserted.count)await t.result.createMany({data:s.rows.map(r=>({...r,edition:s.id}))})
    else await t.edition.findFirstOrThrow({where:{id:s.id,exam:s.exam,version:s.version}})
  }))
}

// Read time is the release barrier. Never fall back to an older row for a removed candidate.
export function lookup(candidate:string,clock:Clock){
  return db.$queryRaw`WITH released AS (
    SELECT DISTINCT ON (e.exam) e.id,e.exam,e.version,s."releaseAt" FROM "Edition" e
    JOIN "Schedule" s ON s.edition=e.id WHERE s."releaseAt"<=${clock.now()}
    ORDER BY e.exam,e.version DESC)
    SELECT e.exam,e.version,e."releaseAt",r.cents,r.rank,r.explanation FROM released e
    JOIN "Result" r ON r.edition=e.id WHERE r.candidate=${candidate}::uuid ORDER BY e."releaseAt" DESC`
}
