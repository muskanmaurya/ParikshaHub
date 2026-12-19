import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {db,fixture,reviewer,finish,wait} from './allocation.mjs'
import cards from '../services/exam-service/dist/cards.js'
export async function execute(count){
  const started=Date.now(),half=count/2
  console.log('Required',count,'concurrency 4')
  const api=await reviewer()
  const exam=await fixture(count)
  const job=await api('admin/'+exam+'/runs',{request:randomUUID()},'POST',202)
  const run=job.id
  console.log({exam,run})
  const allocation=await finish(api,exam,run)
  assert.equal(allocation.state,'COMPLETED')
  assert.equal(allocation.allocated,count)
  await db.$transaction(tx=>cards.startCampaign(tx,run,true))
  while(await cards.enumerate(run,250)){}
  const progress=()=>db.cardCampaign.findUniqueOrThrow({where:{run}})
  const start=Date.now()
  console.log('Prepared ms',start-started)
  let uploaded,peakKiB=0,last=0,unexpected=false
  const children=new Set()
  function spawn(limit){
    const c=fork(new URL('./card-child.mjs',import.meta.url),[run,String(limit)],{stdio:['ignore','ignore','inherit','ipc']})
    c.on('message',m=>{if(m.object)uploaded=m;else peakKiB=Math.max(peakKiB,m.rss)})
    c.on('exit',()=>{if(children.has(c))unexpected=true})
    children.add(c)
    return c
  }
  async function until(fn){
    return wait(async()=>{
      assert(!unexpected,'Worker exited unexpectedly')
      const c=await progress()
      assert.equal(c.failed,0)
      if(Date.now()-last>15000){last=Date.now();console.log(new Date(),c.ready,'ready',peakKiB,'KiB peak')}
      return fn(c)
    },3600000,500)
  }
  try{
    const victim=spawn(half)
    for(let i=1;i<4;i++)spawn(half)
    await until(c=>c.ready===half)
    victim.send(half+1)
    await wait(()=>uploaded,60000,100)
    const before=await progress()
    assert.equal(before.ready,half)
    assert.equal(uploaded.part,half)
    const killed=Date.now()
    const exited=once(victim,'exit')
    children.delete(victim)
    assert(victim.kill('SIGKILL'))
    assert.deepEqual(await exited,[null,'SIGKILL'])
    const interrupted=()=>db.cardJob.findUniqueOrThrow({where:{run_part:{run,part:half}}})
    const old=await interrupted()
    assert.equal(old.state,'PROCESSING')
    console.log({signal:'SIGKILL',pid:victim.pid,ready:before.ready,unfinished:count-half,interrupted:old.size})
    for(const c of children)c.send(count)
    spawn(count)
    await until(async()=> (await interrupted()).state==='READY')
    const recovered=await interrupted()
    assert.notEqual(old.fence,recovered.fence)
    assert.equal(uploaded.object,recovered.object)
    console.log({reclaimed:recovered.size,recoveryMs:Date.now()-killed})
    await until(c=>c.ready===count&&c.state==='READY')
    const ms=Date.now()-start
    console.log({ready:count,ms,perSecond:count*1000/ms,peakKiB,postKillMs:Date.now()-killed})
    const {verify}=await import('./card-check.mjs')
    await verify(run,count)
    console.log('PASS',count===900000?'Scenario 4':'crash smoke',Date.now()-started,'ms total')
  }catch(e){console.error('FAIL',run,e);throw e}
  finally{
    for(const c of children)c.kill('SIGTERM')
    await db.$disconnect()
  }
}
