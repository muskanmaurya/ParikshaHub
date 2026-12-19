import assert from 'node:assert/strict'
import {plan,hub,change,wait,db,bucket,storage,hash,generate} from '../simulators/scan.mjs'
import {connect} from 'amqplib'
import {scoringQueue} from '@parikshahub/shared'

async function run(){
  const count=100
  const p=await plan(count)
  const {id,exam,sheets}=p.manifest
  console.log('Scenario 7',id,'sheets',count)
  const before=Date.now()
  const [first]=await hub(1,p).upload({stopAt:count/2})
  const mid=await wait(async()=>{
    const s=await hub(1,p).progress()
    return s.interruptions===1&&s
  },10000)
  assert.equal(first.sent,50)
  assert.equal(mid.accepted,50)
  assert.equal(mid.completed,null)
  const receipt=()=>db.scanReceipt.findMany({where:{batch:id},orderBy:{sheet:'asc'}})
  const durable=await receipt()
  assert.equal(durable.length,50)
  console.log('Interrupted hub-1 after',mid.accepted,'durable sheets')
  const [resume]=await hub(1,p).upload()
  assert.deepEqual(resume,{action:'RESUME',sent:50})
  const done=await hub(1,p).progress()
  assert.equal(done.accepted,count)
  assert.ok(done.completed)
  const uploadMs=Date.now()-before
  console.log('Resumed hub-1',resume.sent,'completed',done.accepted)
  const second=hub(2,p)
  const copies=await second.upload({repeat:2,replay:true})
  assert.deepEqual(copies,Array(2).fill({action:'REPLAY',sent:count}))
  console.log('hub-2',copies)
  const bad=change(p,0,await generate(sheets[0].candidate,sheets[0].shift,true))
  await second.start({...bad.manifest,id},409)
  const conflict=hub(2,bad)
  await conflict.start()
  await conflict.put(0,bad.images[0],409)
  assert.equal((await conflict.progress()).accepted,0)
  const status=await wait(async()=>{
    const s=await second.progress()
    assert.equal(s.failed+s.review,0)
    return s.ready===count&&s
  })
  assert.equal(status.duplicates,200)
  assert.equal(status.conflicts,1)
  assert.equal(status.completed,done.completed)
  const records=await receipt()
  assert.equal(records.length,count)
  assert.deepEqual(records.filter(r=>durable.some(d=>d.sheet===r.sheet)),durable)
  const rows=await db.answerSheet.findMany({where:{exam}})
  assert.equal(rows.length,count)
  const index=new Map(rows.map(r=>[r.candidate,r]))
  assert.equal(index.size,count)
  const keys=new Set(records.map(r=>r.sheet))
  let bytes=0
  for(const [i,s] of sheets.entries()){
    const row=index.get(s.candidate)
    assert.ok(row&&keys.has(row.id))
    assert.equal(row.shift,s.shift)
    assert.equal(row.state,'READY')
    assert.equal(row.answers.length,150)
    const seed=Buffer.from(hash(s.candidate+':'+s.shift),'hex')
    assert.deepEqual(row.answers,Array.from({length:150},(_,q)=>['A','B','C','D',''][(seed[q%32]+q)%5]))
    assert.equal(row.digest,s.digest)
    const stream=await storage.getObject(bucket,row.object)
    const chunks=[]
    for await(const b of stream)chunks.push(b)
    const raw=Buffer.concat(chunks)
    assert.equal(hash(raw),s.digest)
    assert.deepEqual(raw,p.images[i])
    bytes+=raw.length
  }
  const [events]=await wait(async()=>{
    const [summary]=await db.$queryRaw`SELECT count(*)::int n,count(distinct ("routingKey",envelope->>'aggregateId'))::int u
      FROM "OutboxEvent" WHERE "publishedAt" IS NOT NULL AND envelope->'payload'->>'exam'=${exam}`
    return summary.n>=count*2&&[summary]
  })
  assert.deepEqual(events,{n:200,u:200})
  const conn=await connect(process.env.AMQP_URL)
  try{
    const channel=await conn.createChannel()
    assert.equal((await channel.checkQueue(scoringQueue.queue)).queue,scoringQueue.queue)
    // Active scoring consumers drain deliveries. Verify every confirmed ready ID in the durable inbox.
    await wait(async()=>{
      const n=await db.scoreInput.count({where:{original:{exam}}})
      return n===count
    })
  }finally{await conn.close()}
  console.log({ready:status.ready,missing:0,duplicates:status.duplicates,duplicateRows:0,conflictsRejected:2,
    confirmed:events.n,bytes,uploadMs,acceptedPerSecond:+(count*1000/uploadMs).toFixed(2),totalMs:Date.now()-before})
  console.log('PASS Scenario 7')
}
run().catch(e=>{console.error('FAIL Scenario 7',e);process.exitCode=1}).finally(()=>db.$disconnect())
