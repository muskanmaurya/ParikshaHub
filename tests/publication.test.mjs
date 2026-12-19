import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import express from 'express'
import {TestClock} from '@parikshahub/shared'
import {plan,hub,wait,reviewerHeaders,base} from '../simulators/scan.mjs'
import {keys} from '../simulators/score.mjs'
import service from '../services/publication-service/dist/app.js'
import publication from '../services/publication-service/dist/publication.js'
const {db,project}=publication
const pub='http://publication-service:4004'
async function call(url,headers,body,status=200){
  const r=await fetch(url,{method:body?'POST':'GET',headers,body:JSON.stringify(body)})
  const s=await r.text()
  assert.equal(r.status,status,url+' '+s.slice(0,80))
  if(r.headers.get('content-type')?.includes('application/json'))return JSON.parse(s)
}
async function candidate(fresh=false){
  const headers={'x-portal':'1','content-type':'application/json'}
  const r=await fetch('http://application-service:4001/'+(fresh?'register':'login'),{method:'POST',headers,
    body:JSON.stringify(fresh?{email:randomUUID()+'@example.test',password:randomUUID()}:
      {email:'candidate@example.test',password:'Candidate-demo-2026'})})
  assert.equal(r.status,200)
  return {id:(await r.json()).id,headers:{...headers,cookie:r.headers.get('set-cookie').split(';')[0]}}
}
test('sealed projection, release boundary, ownership, immutable history and revised explanation',async t=>{
  const reviewer=await reviewerHeaders(),me=await candidate(),other=await candidate(true)
  const p=await plan(60,true,true),{exam,run}=p.manifest
  assert.ok(p.manifest.sheets.some(r=>r.candidate===me.id))
  const origin=base+'/review/marks/'+exam
  const command=(version)=>({run,request:randomUUID(),base:version-1,keys:keys(version>1),final:version>1,reason:'Paper revision '+version})
  const first=await call(origin,reviewer,command(1),202)
  const at=Date.now()-Date.now()%60000+120000
  const body={releaseAt:new Date(at).toISOString()}
  const schedule=id=>pub+'/admin/'+id+'/schedule'
  await call(schedule(first.id),reviewer,body,409)
  await hub(1,p).upload()
  const completed=async id=>wait(async()=>{
    const s=await call(origin,reviewer)
    assert.ok(!['FAILED','BLOCKED'].includes(s.latest.state),s.latest.error)
    return s.active?.id===id
  })
  await completed(first.id)
  await call(schedule(first.id),reviewer,body,409)
  const {id}=await call(origin,reviewer,command(2),202)
  await completed(id)
  const live=await call(origin+'/'+id,reviewer)
  const expected=live.merit.find(r=>r.candidate===me.id)
  await wait(()=>db.edition.findUnique({where:{id}}))
  const event={producer:'evaluation-service',eventType:'evaluation.calculation.completed',schemaVersion:1,
    eventId:randomUUID(),aggregateId:exam,aggregateVersion:2,payload:{exam,calculation:id,keyVersion:2,
      complete:true,final:true,scored:60,expected:60}}
  await Promise.all([project(event),project(event)])
  assert.equal(await db.result.count({where:{edition:id}}),60)
  await call(base+'/explanation/'+id+'/'+me.id,{...me.headers,'x-demo-ticket':expected.ticket},undefined,403)
  await call(base+'/internal/results/'+id,me.headers,undefined,403)
  await call(pub+'/mine',{},undefined,401)
  await call(schedule(id),me.headers,body,403)
  await call(schedule(id),reviewer,{releaseAt:new Date(0).toISOString()},409)
  await call(schedule(id),reviewer,body,201)
  await call(schedule(id),reviewer,body)
  await call(schedule(id),reviewer,{releaseAt:new Date(at+60000).toISOString()},409)
  const read=async(url,user)=>(await call(url,user.headers)).find(r=>r.exam===exam)
  assert.equal(await read(pub+'/mine',me),undefined)
  // The exact HTTP router with an isolated clock. No time override on the live service.
  const clock=new TestClock(at-1)
  const local=express().use(service.routes(clock)).listen(0,'127.0.0.1')
  t.after(async()=>{local.close();await db.$disconnect()})
  await once(local,'listening')
  const mine='http://127.0.0.1:'+local.address().port+'/mine'
  assert.equal(await read(mine,me),undefined)
  clock.advance(1)
  const result=await read(mine,me)
  assert.deepEqual([result.version,result.cents,result.rank],[2,expected.cents,expected.rank])
  const preview=await call(base+'/explanation/'+id+'/'+me.id,{...reviewer,'x-demo-ticket':expected.ticket})
  assert.deepEqual(result.explanation,preview)
  assert.ok(Number.isFinite(result.explanation.normalizationDelta))
  assert.equal(await read(mine+'?candidate='+me.id,other),undefined)
  await assert.rejects(db.result.updateMany({where:{edition:id},data:{cents:1}}),/Immutable result history/)
  if(process.env.SCENARIO12==='1'){
    const ids=live.merit.map(m=>m.candidate)
    const frozen=new TestClock(at-1)
    for(const instant of [at-1,at]){
      for(const c of ids){
        const rows=await publication.lookup(c,frozen)
        const own=rows.filter(x=>x.exam===exam)
        assert.equal(own.length,instant===at?1:0)
        if(own.length){
          const m=live.merit.find(x=>x.candidate===c)
          assert.deepEqual([own[0].version,own[0].cents,own[0].rank],[2,m.cents,m.rank])
        }
      }
      frozen.advance(1)
    }
    console.log('All 60 identities gated at T-1 ms and matched at T')
    console.log('RESULT_FIXTURE '+Buffer.from(JSON.stringify(result)).toString('base64'))
  }
  const next=await call(origin,reviewer,command(3),202)
  await completed(next.id)
  await wait(()=>db.edition.findUnique({where:{id:next.id}}))
  const interval=process.env.SCENARIO12==='1'?600000:60000
  await call(schedule(next.id),reviewer,{releaseAt:new Date(at+interval).toISOString()},201)
  assert.equal((await read(mine,me)).version,2)
  clock.advance(interval)
  await project({...event,eventId:randomUUID()})
  assert.equal((await read(mine,me)).version,3)
  assert.equal(await db.result.count({where:{edition:id}}),60)
  console.log('60 results per version; T-1 hidden; T released; cross-owner hidden; stale v2 replay preserved v3')
})
