import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import sharp from 'sharp'
import {db,fixture,reviewer,session,finish,wait} from '../scenarios/allocation.mjs'
import {allocate} from '../services/exam-service/dist/algorithm.js'
import {project} from '../services/exam-service/dist/db.js'
import {once} from '@parikshahub/shared'

after(()=>db.$disconnect())
const row=(id,time=0,ground=false,scribe=false,prefs=[1,2,3])=>[id,id,time,10,prefs,ground,scribe,4,'PAID']
const slot=(n,d,capacity,ground=0,scribes=0)=>({slot:n,district:d,capacity,ground,scribes})
test('permutations, stable tie, preference rounds and time',()=>{
  const rows=[row('b'),row('a'),row('c',1,false,false,[2,1,3])]
  const slots=[slot(11,1,1),slot(21,2,1),slot(31,3,1)]
  const first=allocate(rows,slots)
  const second=allocate([...rows].reverse(),[...slots].reverse())
  assert.equal(first.input,second.input)
  assert.equal(first.output,second.output)
  assert.deepEqual([...first.ranks],[3,1,1])
  assert.equal(allocate([row('b',1),row('a',2)],slots).ranks[0],1)
  assert.notEqual(first.input,allocate(rows,[...slots,slot(41,4,1)]).input)
})
test('reserved resources, fallback and explicit unallocated',()=>{
  const rows=[row('a'),row('b',1,true),row('c',2,true,true),row('d',3)]
  const result=allocate(rows,[slot(11,1,2,2,1),slot(41,4,1)])
  assert.deepEqual([...result.ranks],[4,1,1,0])
  assert.equal(result.codes[1]%2048,2)
  assert.equal(result.codes[2]%2048,1)
  assert.equal(result.allocated,3)
})
test('generated applicant orders preserve stable output and unique accessible seats',()=>{
  for(let seed=1;seed<=60;seed++){
    const rows=Array.from({length:100},(_,i)=>row(String(i),(i*seed)%19,i%7===0,i%17===0))
    const slots=[slot(11,1,45,10,4),slot(22,2,60,15,6)]
    const a=allocate(rows,slots)
    assert.equal(a.allocated,100)
    assert.equal(new Set(a.codes).size,100)
    assert.equal(a.output,allocate([...rows.slice(seed),...rows.slice(0,seed)],slots).output)
    rows.forEach((v,i)=>{
      const s=slots.find(s=>s.slot===Math.floor(a.codes[i]/2048)),seat=a.codes[i]%2048
      assert.ok(seat>=1&&seat<=s.capacity)
      if(v[5])assert.ok(seat<=s.ground)
      if(v[6])assert.ok(seat<=s.scribes)
    })
  }
})

test('duplicate, stale and skipped versions',async()=>{
  const exam=await fixture(0)
  const payload={exam,application:randomUUID(),candidate:randomUUID(),submitted:new Date().toISOString(),
    qualified:new Date().toISOString(),stage:'WAIVED',preferences:[1,2,3],ground:true,scribe:false}
  const msg={eventType:'eligibility.confirmed',producer:'application-service',payload,aggregateId:payload.application,
    eventId:randomUUID(),aggregateVersion:5}
  const apply=e=>db.$transaction(tx=>once(tx,'test-'+exam,e,t=>project(t,e)))
  assert.equal(await apply(msg),true)
  assert.equal(await apply(msg),false)
  await apply({...msg,eventId:randomUUID(),aggregateVersion:10,payload:{...payload,scribe:true}})
  await apply({...msg,eventId:randomUUID(),aggregateVersion:9})
  const snapshot=await db.eligible.findMany({where:{exam}})
  assert.equal(snapshot.length,1)
  assert.equal(snapshot[0].version,10)
  assert.ok(snapshot[0].scribe)
})
test('real paid and waived events, draft and unpaid exclusion, protected APIs',async()=>{
  const admin=await reviewer()
  await session()('admin/board-demo',undefined,'GET',401)
  const image=await sharp({create:{width:20,height:30,channels:3,background:'navy'}}).png().toBuffer()
  const ids=[]
  for(const waiver of [true,false]){
    const email=randomUUID()+'@example.test'
    const api=session()
    const post=(path,body,status=200)=>api(path,body,'POST',status,'application')
    const user=await post('register',{email,password:randomUUID()})
    await api('admin/board-demo/runs',{request:randomUUID()},'POST',403)
    await api('admin/board-demo',undefined,'GET',403)
    await admin('admin/configure',{email,waiver,mode:'success'},'POST',204,'application')
    const {id}=await post('applications',{name:'Synthetic Example',birth:'2000-01-01',districts:[4,2,1],ground:true,scribe:true},201)
    ids.push(id)
    const find=()=>db.eligible.findFirst({where:{application:id}})
    assert.equal(await find(),null)
    const base='applications/'+id
    await api(base+'/photo',image,'PUT',204,'application')
    await post(base+'/submit',{},204)
    if(!waiver){
      assert.equal(await find(),null)
      await post(base+'/pay',{},202)
    }
    const e=await wait(find)
    assert.equal(e.stage,waiver?'WAIVED':'PAID')
    assert.equal(e.candidate,user.id)
    assert.deepEqual(e.preferences,[4,2,1])
    assert.ok(e.ground&&e.scribe)
    assert.equal((await api('mine')).state,'Awaiting allocation')
  }
  assert.equal(await db.eligible.count({where:{application:{in:ids}}}),2)
})
test('idempotent concurrent requests, fenced restart, incomplete cannot replace active',async()=>{
  const api=await reviewer(),exam=await fixture(90),base='admin/'+exam
  const request=randomUUID()
  const trigger=()=>api(base+'/runs',{request},'POST',202)
  const results=await Promise.all([trigger(),trigger(),trigger()])
  const first=results[0]
  assert.ok(results.every(r=>r.id===first.id))
  const done=await finish(api,exam,first.id)
  assert.equal(done.allocated,90)
  const decision=await db.decision.findFirstOrThrow({where:{run:first.id}})
  await assert.rejects(db.decision.create({data:{...decision,candidate:randomUUID()}}),{code:'P2002'})
  await assert.rejects(db.decision.create({data:{...decision,candidate:randomUUID(),seat:9999}}),/constraint/)
  // Inject persisted crash state on a separate job, including one abandoned staged decision.
  const second=await db.$transaction(async tx=>{
    const r=await tx.allocationRun.create({data:{exam,version:2,request:randomUUID(),correlation:randomUUID(),
      algorithm:done.algorithm,revision:done.revision,state:'RUNNING',attempt:1,lease:new Date(0)}})
    await tx.$executeRaw`INSERT INTO "Inventory"(run,slot,district,capacity,ground,scribes)
      SELECT ${r.id}::uuid,slot,district,capacity,ground,scribes FROM "Inventory" WHERE run=${first.id}::uuid`
    await tx.decision.create({data:{...decision,run:r.id}})
    return r
  })
  const recovered=await finish(api,exam,second.id)
  assert.equal(recovered.attempt,2)
  assert.equal(recovered.output,done.output)
  await db.$transaction([db.centre.updateMany({where:{exam},data:{ground:0,scribes:0}}),
    db.examination.update({where:{id:exam},data:{revision:{increment:1}}})])
  const third=await api(base+'/runs',{request:randomUUID()},'POST',202)
  const incomplete=await finish(api,exam,third.id)
  assert.equal(incomplete.state,'INCOMPLETE')
  assert.ok(incomplete.allocated<90)
  assert.notEqual(incomplete.input,done.input)
  assert.equal((await api(base)).active.id,second.id)
  assert.ok((await api(base+'/runs/'+third.id+'/decisions?unallocated=1')).length)
})
