import assert from 'node:assert/strict'
import {isDeepStrictEqual} from 'node:util'
import {randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'

const api='http://web/api/'
const phase=process.env.PHASE??'online'
const fixture=process.env.EXPECTED?JSON.parse(Buffer.from(process.env.EXPECTED,'base64')):null
async function session(other=false){
  const r=await fetch(api+'application/'+(other?'register':'login'),{method:'POST',
    headers:{'content-type':'application/json','x-portal':'1'},signal:AbortSignal.timeout(15000),
    body:JSON.stringify(other?{email:randomUUID()+'@example.test',password:randomUUID()}:
      {email:'candidate@example.test',password:'Candidate-demo-2026'})})
  assert.equal(r.status,200,'Authentication failed')
  const {id}=await r.json()
  return {id,cookie:r.headers.get('set-cookie').split(';')[0]}
}
async function read(user,suffix=''){
  const r=await fetch(api+'publication/mine'+suffix,{headers:{cookie:user.cookie},signal:AbortSignal.timeout(8000)})
  if(!r.ok){await r.body?.cancel();throw Object.assign(Error('HTTP error'),{status:r.status})}
  return r.json()
}
const owner=await session()
const sessions=[owner]
for(let i=1;i<5;i++)sessions.push(await session())
let expected=fixture
if(!expected){
  expected=(await read(owner)).find(x=>x.explanation?.changes)
  assert.ok(expected,'Run Scenario 12 first to seed a released result')
}
const target=rows=>rows.filter(r=>r.exam===expected.exam)
if(phase==='offline'){
  const at=Date.parse(expected.releaseAt)
  assert.ok(at>Date.now()&&at-Date.now()<150000,'Missed or invalid release window')
  assert.deepEqual(target(await read(owner)),[])
  assert.ok(Date.now()<at)
  console.log('Offline: authenticated live request hidden before release')
  await sleep(Math.max(0,at-Date.now()))
  assert.deepEqual(target(await read(owner)),[expected])
  console.log('First live result verified at T+'+(Date.now()-at)+'ms')
  const outsider=await session(true)
  assert.deepEqual(await read(outsider,'?candidate='+owner.id),[])
  console.log('Foreign result hidden; version, marks, rank and explanation matched')
}
assert.deepEqual(target(await read(owner)),[expected])
const deadline=Date.now()+90000
let failures=0
for(const clients of [10,50,100,200]){
  const times=[]
  let http=0,timeout=0,incorrect=0,transport=0
  const started=performance.now()
  const loops=Math.max(5,Math.ceil(300/clients))
  await Promise.all(Array.from({length:clients},async(_,i)=>{
    for(let j=0;j<loops&&Date.now()<deadline;j++){
      const t=performance.now()
      try{
        const data=await read(sessions[i%sessions.length])
        if(!isDeepStrictEqual(target(data),[expected]))incorrect++
      }catch(e){
        if(e.status)http++
        else if(e.name==='TimeoutError')timeout++
        else transport++
      }
      times.push(performance.now()-t)
    }
  }))
  const seconds=(performance.now()-started)/1000
  times.sort((a,b)=>a-b)
  const requests=times.length
  const pct=p=>Math.round(times[Math.ceil(requests*p/100)-1])
  const bad=http+timeout+incorrect+transport
  console.log(JSON.stringify({phase,clients,requests,seconds:+seconds.toFixed(3),rps:+(requests/seconds).toFixed(1),
    p50:pct(50),p95:pct(95),p99:pct(99),http,timeout,incorrect,transport}))
  failures+=bad
  if(Date.now()>=deadline||bad>requests*0.05){process.exitCode=1;break}
}
if(failures)process.exitCode=1
