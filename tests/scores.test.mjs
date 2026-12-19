import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import marks from '../services/evaluation-service/dist/marks.js'
import worker from '../services/evaluation-service/dist/score-worker.js'
import {db} from '../simulators/scan.mjs'
import {setup,keys} from '../simulators/score.mjs'
after(()=>db.$disconnect())

test('exact quarter units, blanks, multi-answer, dropped and invalid responses',()=>{
  const answers=Array(150).fill(''),key=Array(150).fill('A')
  answers.splice(0,3,'A','D','C')
  key.splice(0,4,'A','A','BC','-')
  const r=marks.score(answers,key)
  assert.deepEqual([r.quarters,r.correct,r.incorrect,r.dropped,r.blank],[11,2,1,1,146])
  assert.equal(marks.score(Array(150).fill('D'),Array(150).fill('B')).quarters,-150)
  for(const bad of ['AA','ABCDX','A-',''])assert.throws(()=>marks.score(answers,[bad,...key.slice(1)]))
  assert.throws(()=>marks.score(answers,key.slice(1)))
  assert.throws(()=>marks.score(['Z',...answers.slice(1)],key))
})
test('seeded random scoring invariant, 200 papers',()=>{
  let seed=20261219
  const pick=s=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return s[seed%s.length]}
  for(let n=0;n<200;n++){
    const a=Array.from({length:150},()=>pick(['A','B','C','D','']))
    const k=a.map(()=>pick(['-','A','BD','C','ABCD']))
    const r=marks.score(a,k)
    assert.equal(r.correct+r.incorrect+r.blank+r.dropped,150)
    assert.equal(r.quarters,r.detail.reduce((x,y)=>x+y))
    assert.equal(r.quarters,a.reduce((v,x,i)=>v+(k[i]==='-'?4:x===''?0:k[i].includes(x)?4:-1),0))
  }
})
const mark=(candidate,shift,quarters,incorrect=2,birth='2000-01-01')=>({candidate,shift,quarters,incorrect,birth})
test('population SD, zero SD, negatives, rounding, empty shift and stable merit order',()=>{
  const a=[mark('b',1,-1),mark('a',1,-1),mark('c',2,-1,1),mark('d',3,-1,2,'1999-01-01')]
  const {merit}=marks.normalize(a)
  assert.deepEqual(merit.map(r=>r.candidate),['c','d','a','b'])
  assert.ok(merit.every(r=>r.cents===-25))
  assert.deepEqual(marks.normalize([...a].reverse()).merit,merit)
  assert.throws(()=>marks.normalize(a.slice(0,3)))
  for(const sign of [-1,1]){
    const result=marks.normalize([mark('a',1,sign),mark('b',2,0),mark('c',3,0),mark('d',3,0),
      ...Array.from({length:6},(_,i)=>mark(String(i),3,0))])
    assert.equal(result.merit[0].cents,sign*3)
    assert.equal(+result.stats.overall.sd,0.075)
  }
})
test('authorization, immutable history, durable partial scores, SIGKILL recovery and stale fence',async()=>{
  const {api,command,complete,root}=await setup()
  assert.equal((await fetch(root,{headers:{'x-portal':'1'}})).status,401)
  const first=command(1)
  await api('',{...first,reason:' '},400)
  await api('',{...first,keys:first.keys.slice(1)},400)
  const {id}=await api('',first)
  await complete(id)
  await api('',command(1),409)
  await assert.rejects(db.paperKey.updateMany({where:{calculation:id},data:{choices:keys()[1]}}),/Immutable evaluation evidence/)
  await assert.rejects(db.rawScore.updateMany({where:{calculation:id},data:{quarters:0}}),/Immutable evaluation evidence/)
  const c=await db.calculation.findUniqueOrThrow({where:{id}})
  // Reserve an isolated second campaign for the child before enabling a normal lease takeover.
  const owned=await db.calculation.create({data:{exam:c.exam,run:c.run,version:2,request:randomUUID(),
    reviewer:c.reviewer,correlation:c.correlation,reason:'Worker crash fixture',formula:c.formula,roster:c.roster,
    total:c.total,final:true,state:'RUNNING',attempts:1,fence:randomUUID(),due:new Date(Date.now()+30000),
    keys:{create:keys(true).map((choices,i)=>({shift:i+1,choices}))}}})
  const child=fork(new URL('./score-child.mjs',import.meta.url),[owned.id])
  const exit=once(child,'exit')
  try{
    const [msg]=await once(child,'message',{signal:AbortSignal.timeout(15000)})
    assert.equal(msg,'checkpoint')
    assert.equal(await db.rawScore.count({where:{calculation:owned.id}}),20)
    assert.equal((await api()).active.id,id)
    assert.ok(child.kill('SIGKILL'))
    assert.deepEqual(await exit,[null,'SIGKILL'])
  }finally{if(child.exitCode===null&&!child.killed)child.kill('SIGKILL')}
  const recovered=await complete(owned.id)
  assert.equal(recovered.scores.length,60)
  const done=await db.calculation.findUniqueOrThrow({where:{id:owned.id}})
  assert.equal(done.attempts,2)
  assert.notEqual(done.fence,owned.fence)
  await assert.rejects(db.$transaction(tx=>worker.lock(tx,owned)),/Lost lease/)
  console.log('SIGKILL after 20/60, recovered 40, sealed 60, stale fence rejected')
})
