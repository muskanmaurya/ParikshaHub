import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {db,fixture,reviewer,finish,wait} from './allocation.mjs'

async function verify(r){
  assert.equal(r.state,'COMPLETED')
  assert.equal(r.total,900000)
  assert.equal(r.allocated,r.total)
  const [stats]=await db.$queryRaw`WITH seats AS (
      SELECT d.*,i.district,i.slot AS existing FROM "Decision" d
      LEFT JOIN "Inventory" i ON i.run=d.run AND i.slot=d.slot
      WHERE d.run=${r.id}::uuid AND d.attempt=${r.attempt}
    )
    SELECT count(*)::int AS total,count(*) FILTER(WHERE seat IS NULL)::int AS unallocated,
      count(*) FILTER(WHERE existing IS NULL OR seat>capacity OR seat<1)::int AS violations,
      count(*) FILTER(WHERE (snapshot->>5)::boolean AND seat>ground OR (snapshot->>6)::boolean AND seat>scribes)::int AS inaccessible,
      count(*) FILTER(WHERE (snapshot->>5)::boolean)::int AS accessible,
      count(*) FILTER(WHERE (snapshot->>6)::boolean)::int AS scribe,
      count(*) FILTER(WHERE reason='FALLBACK')::int AS fallback,
      count(*) FILTER(WHERE reason LIKE 'PREFERENCE_%' AND
        (snapshot->4->>((right(reason,1))::int-1))::int<>district)::int AS wrong
    FROM seats`
  const [duplicates]=await db.$queryRaw`SELECT
    (count(*)-count(distinct candidate))::int AS candidates,
    (count(*)-count(distinct application))::int AS applications,
    (count(*)-count(distinct slot*2048+seat))::int AS seats
    FROM "Decision" WHERE run=${r.id}::uuid AND attempt=${r.attempt}`
  const [inventory]=await db.$queryRaw`SELECT count(distinct (i.slot/10))::int AS centres,count(*)::int AS shifts,
    sum(i.capacity)::int AS capacity,count(*) FILTER(WHERE u.n>i.capacity)::int AS overfilled
    FROM "Inventory" i LEFT JOIN (SELECT slot,count(*) n FROM "Decision" WHERE run=${r.id}::uuid
      AND attempt=${r.attempt} GROUP BY slot) u ON i.slot=u.slot WHERE i.run=${r.id}::uuid`
  const [hash]=await db.$queryRaw`SELECT encode(sha256(convert_to(string_agg(
    application::text||'|'||candidate::text||'|'||(slot*2048+seat)::text||'|'||
    (CASE WHEN reason='FALLBACK' THEN '4' ELSE right(reason,1) END)||chr(10),
    '' ORDER BY (snapshot->>2)::bigint,application),'UTF8')),'hex') AS digest
    FROM "Decision" WHERE run=${r.id}::uuid AND attempt=${r.attempt}`
  console.log(JSON.stringify({version:r.version,allocated:r.allocated,stats,duplicates,inventory,
    metrics:r.metrics,input:r.input,output:r.output}))
  assert.equal(stats.total,900000)
  for(const name of ['unallocated','violations','inaccessible','wrong'])assert.equal(stats[name],0)
  assert.ok(stats.scribe>0&&stats.accessible>0&&stats.fallback>0)
  assert.deepEqual(duplicates,{candidates:0,applications:0,seats:0})
  assert.deepEqual(inventory,{centres:450,shifts:1350,capacity:945000,overfilled:0})
  assert.equal(hash.digest,r.output)
  assert.equal((await db.examination.findUniqueOrThrow({where:{id:r.exam}})).active,r.id)
  await wait(()=>db.outboxEvent.count({where:{routingKey:'exam.allocation.completed.v1',
    envelope:{path:['payload','run'],equals:r.id},publishedAt:{not:null}}}))
}
try {
  const start=Date.now()
  const api=await reviewer()
  const exam=await fixture(900000)
  console.log('exam',exam,'preparationMs',Date.now()-start)
  const runs=[]
  for(let i=0;i<2;i++){
    const began=Date.now()
    const job=await api('admin/'+exam+'/runs',{request:randomUUID()},'POST',202)
    const r=await finish(api,exam,job.id)
    console.log('requestToCompletionMs',Date.now()-began)
    await verify(r)
    runs.push(r)
  }
  assert.notEqual(runs[0].id,runs[1].id)
  assert.equal(runs[0].input,runs[1].input)
  assert.equal(runs[0].output,runs[1].output)
  console.log('PASS Scenario 2 | 900000 applicants x 2 | identical persisted results | totalMs',Date.now()-start)
}catch(error){
  console.error('FAIL Scenario 2',error)
  process.exitCode=1
}finally{await db.$disconnect()}
