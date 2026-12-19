import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
import {setup,keys} from '../simulators/score.mjs'
import {db,wait,base,reviewerHeaders} from '../simulators/scan.mjs'
import worker from '../services/evaluation-service/dist/score-worker.js'

// Independent two-pass population calculation over the known synthetic marks.
function check(result,roster,revised){
  const papers=keys(revised)
  assert.deepEqual(result.keys.map(k=>k.choices),papers)
  assert.equal(result.scores.length,60)
  assert.equal(result.merit.length,60)
  const rows=roster.map(({candidate,shift,digest},i)=>{
    const seed=createHash('sha256').update(candidate+':'+shift).digest()
    const answers=Array.from({length:150},(_,q)=>'ABCD'[(seed[q%32]+q)%5]??'')
    const detail=answers.map((a,q)=>{
      const k=papers[shift-1][q]
      return k==='-'?4:!a?0:k.split('').includes(a)?4:-1
    })
    const score=result.scores.find(s=>s.candidate===candidate)
    const raw=detail.reduce((v,m)=>v+m/4,0)
    const wrong=detail.filter(v=>v===-1).length
    assert.equal(score.input.digest,digest)
    assert.equal(score.input.recognition,1)
    assert.equal(score.shift,shift)
    assert.deepEqual(score.detail,detail)
    assert.equal(score.quarters,raw*4)
    assert.equal(score.incorrect,wrong)
    assert.equal(score.dropped,revised&&shift===1?1:0)
    assert.equal(score.blank,detail.filter(v=>v===0).length)
    assert.equal(score.correct,detail.filter(v=>v===4).length-score.dropped)
    return {candidate,shift,raw,wrong,answers,detail,birth:Date.UTC(1990+i%10,i%12,1)}
  })
  function stats(records,saved){
    const n=records.length
    const mean=records.reduce((v,r)=>v+r.raw,0)/n
    const sd=Math.sqrt(records.reduce((v,r)=>v+(r.raw-mean)**2,0)/n)
    assert.equal(saved.n,n)
    assert.ok(Math.abs(mean-Number(saved.mean))<1e-10&&Math.abs(sd-Number(saved.sd))<1e-10)
    return {mean,sd}
  }
  const all=stats(rows,result.stats.overall)
  const shifts=[1,2,3].map(s=>stats(rows.filter(r=>r.shift===s),result.stats.shifts[s-1]))
  for(const r of rows){
    const st=shifts[r.shift-1]
    const x=(r.raw-st.mean)/st.sd*all.sd+all.mean
    r.cents=Math.sign(x)*Math.round(Math.abs(x)*100)
  }
  const ranked=[...rows].sort((a,b)=>b.cents-a.cents||a.wrong-b.wrong||a.birth-b.birth||a.candidate.localeCompare(b.candidate))
  assert.deepEqual(result.merit.map(m=>[m.candidate,m.cents,m.rank]),ranked.map((r,i)=>[r.candidate,r.cents,i+1]))
  return rows
}
async function run(){
  const start=Date.now()
  const {api,p,exam,command,complete}=await setup()
  const prepared=Date.now()
  const first=command(1)
  const {id}=await api('',first)
  const initial=await complete(id)
  const firstMs=Date.now()-prepared
  const old=check(initial,p.manifest.sheets,false)
  const event=await db.outboxEvent.findFirstOrThrow({where:{routingKey:'scan.sheet.ready.v1',envelope:{path:['payload','exam'],equals:exam}}})
  await worker.receive(event.envelope)
  await worker.receive({...event.envelope,eventId:randomUUID()})
  const revision=command(2),t=Date.now()
  const [a,b]=await Promise.all([api('',revision),api('',revision)])
  assert.equal(a.id,b.id)
  const revised=await complete(a.id)
  const revisedMs=Date.now()-t
  const rows=check(revised,p.manifest.sheets,true)
  assert.deepEqual(await api('/'+id),initial)
  assert.equal(await db.rawScore.count({where:{calculation:{in:[id,a.id]}}}),120)
  assert.equal(new Set(revised.scores.map(r=>r.sheet)).size,60)
  assert.equal(await db.scoreInput.count({where:{original:{exam}}}),60)
  const reviewer=await reviewerHeaders()
  let changed=0,other=0
  for(const [i,r] of rows.entries()){
    const prev=old[i]
    const token=revised.merit.find(m=>m.candidate===r.candidate).ticket
    const url=base+'/explanation/'+a.id+'/'+r.candidate
    const response=await fetch(url,{headers:{...reviewer,'x-demo-ticket':token}})
    assert.equal(response.status,200)
    const why=await response.json()
    assert.equal(why.reason,revision.reason)
    assert.equal(why.rawDelta,r.raw-prev.raw)
    assert.equal(why.normalizedDelta,(r.cents-prev.cents)/100)
    assert.equal(why.normalizationDelta,(r.cents-prev.cents-100*why.rawDelta)/100)
    assert.deepEqual(why.changes,r.shift===1?[0,1,2,3].map(q=>({question:q+1,before:'ABCD'[q],after:'BCD-'[q],
      response:r.answers[q],delta:(r.detail[q]-prev.detail[q])/4})):[])
    if(why.normalizedDelta){changed++;if(r.shift!==1)other++}
    if(i===0||i===20)console.log('shift',r.shift,'raw',prev.raw,'->',r.raw,'normalized',prev.cents/100,'->',r.cents/100)
    if(!i)assert.equal((await fetch(url,{headers:{...reviewer,'x-demo-ticket':revised.merit.find(m=>m.candidate!==r.candidate).ticket}})).status,403)
  }
  assert.ok(other>0)
  await wait(async()=>await db.outboxEvent.count({where:{routingKey:{startsWith:'evaluation.'},publishedAt:{not:null},
    envelope:{path:['payload','exam'],equals:exam}}})===4)
  // A separate incomplete revision must never supersede the sealed preview.
  const facts=await db.calculation.findUniqueOrThrow({where:{id:a.id}})
  facts.roster[0].attendance='UNKNOWN'
  const pending=await api('',{...command(3),reason:'Unconfirmed attendance test',roster:facts.roster})
  await wait(async()=>{
    const state=await api()
    assert.equal(state.active.id,a.id)
    return state.latest.id===pending.id&&state.latest.state==='BLOCKED'
  })
  console.log({exam,shifts:[20,20,20],changes:3,drops:1,scores:120,explanations:60,changed,other,
    setupMs:prepared-start,firstMs,revisedMs,totalMs:Date.now()-start})
  console.log('PASS Scenario 10')
}
run().catch(e=>{console.error('FAIL Scenario 10',e);process.exitCode=1}).finally(()=>db.$disconnect())
