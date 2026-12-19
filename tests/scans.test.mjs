import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {hub,plan,change,wait,db,storage,bucket,generate,base} from '../simulators/scan.mjs'
import worker from '../services/evaluation-service/dist/scan-worker.js'
after(()=>db.$disconnect())

test('hub credentials, roster and reviewer authorization',async()=>{
  const p=await plan(2),a=hub(1,p)
  assert.equal((await fetch(a.url)).status,401)
  assert.equal((await fetch(a.url,{headers:{authorization:'Bearer invalid'}})).status,401)
  assert.equal((await fetch(base+'/review/plan',{method:'POST',headers:{'x-portal':'1'}})).status,401)
  assert.equal((await fetch('http://exam-service:4002/internal/scan-roster',{method:'POST'})).status,403)
  const m=structuredClone(p.manifest)
  await a.start({...m,exam:'wrong'},409)
  m.sheets[0].shift=m.sheets[0].shift%3+1
  await a.start(m,422)
  m.sheets[0].candidate=randomUUID()
  await a.start(m,422)
  await a.start({...m,sheets:[m.sheets[0],m.sheets[0]]},400)
})
test('resume from durable receipts and cross-hub concurrent duplicate submissions',async()=>{
  const p=await plan(6),a=hub(1,p),b=hub(2,p)
  await a.upload({stopAt:3})
  assert.equal((await a.progress()).accepted,3)
  await Promise.all([a.start(),b.start()])
  const replies=await Promise.all([a.put(3),b.put(3),a.put(3)])
  assert.equal(replies.filter(r=>r.action==='ACCEPT').length,1)
  assert.equal((await hub(1,p).upload())[0].sent,2)
  await b.upload({replay:true})
  const s=await a.progress()
  assert.ok(s.completed)
  assert.equal(s.accepted,6)
  assert.equal(s.duplicates,8)
  assert.equal(await db.answerSheet.count({where:{exam:p.manifest.exam}}),6)
  const changed=change(p,2,await generate(randomUUID(),1))
  await b.start({...changed.manifest,id:p.manifest.id},409)
  const other=hub(2,changed)
  await other.start()
  await other.put(2,changed.images[2],409)
  await other.put(1)
  assert.equal((await other.progress()).duplicates,1)
})
test('checksum and invalid image rejected, ambiguous marks isolated, valid neighbor ready',async()=>{
  const p=await plan(3)
  const altered=change(change(p,0,Buffer.from('bad image')),1,await generate(randomUUID(),2,true))
  const a=hub(3,altered)
  await a.start()
  await a.put(0,altered.images[0],422)
  await a.put(2,p.images[1],422)
  await a.put(1)
  await a.put(2)
  const status=await wait(async()=>{
    const s=await a.progress()
    return s.review===1&&s.ready===1&&s
  })
  assert.equal(status.rejected,2)
  assert.equal(status.accepted,2)
  assert.equal(status.completed,null)
  const review=await db.answerSheet.findFirstOrThrow({where:{exam:p.manifest.exam,state:'REVIEW'}})
  assert.equal(review.answers,null)
  const [n]=await db.$queryRaw`SELECT count(*)::int AS n FROM "OutboxEvent"
    WHERE "routingKey"='scan.sheet.ready.v1' AND envelope->>'aggregateId'=${review.id}`
  assert.equal(n.n,0)
})
test('worker reclaims persisted abandoned lease and rejects stale completion',async()=>{
  const {manifest:m,images}=await plan(2)
  const {candidate,shift,digest}=m.sheets[0]
  const object='v1/'+m.run+'/'+candidate+'/'+digest+'.png'
  await storage.putObject(bucket,object,images[0],images[0].length)
  // Seed only a lost worker checkpoint. The running Compose worker must recover it.
  const abandoned=await db.answerSheet.create({data:{exam:m.exam,run:m.run,candidate,shift,object,digest,
    bytes:images[0].length,correlation:m.id,state:'PROCESSING',fence:randomUUID(),due:new Date(0),attempts:1}})
  const row=await wait(()=>db.answerSheet.findFirst({where:{id:abandoned.id,state:'READY'}}))
  assert.equal(row.attempts,2)
  assert.notEqual(row.fence,abandoned.fence)
  assert.equal(await worker.processSheet(abandoned),false)
  assert.equal(row.answers.length,150)
  assert.equal(await db.scanAudit.count({where:{sheet:row.id,action:'READY'}}),1)
})
