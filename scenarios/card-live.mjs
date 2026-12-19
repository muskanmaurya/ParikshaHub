import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import sharp from 'sharp'
import {db,reviewer,session,finish,wait} from './allocation.mjs'
import cards from '../services/exam-service/dist/cards.js'
import {decode} from './card-check.mjs'

export async function downloadCheck(replace=false){
  const admin=await reviewer(),api=session(),other=session()
  const app='http://application-service:4001/',exam='http://exam-service:4002/'
  const path='mine/card/download'
  const email='card-'+randomUUID()+'@example.test',password='Card-demo-2026'
  const user=await api('register',{email,password},'POST',200,'application')
  await other('register',{email:randomUUID()+'@example.test',password:randomUUID()},'POST',200,'application')
  await session()(path,undefined,'GET',401)
  await api(path,undefined,'GET',202)
  await api('admin/board-demo/cards',{},'POST',403)
  await api('internal/card-sources',[],'POST',403,'application')
  await admin('admin/configure',{email,waiver:true,mode:'success'},'POST',204,'application')
  const {id}=await api('applications',{name:'Demo Card Holder',birth:'2000-01-01',districts:[4,2,1],ground:true,scribe:true},'POST',201,'application')
  const image=await sharp('services/exam-service/synthetic.jpg').png().toBuffer()
  await api('applications/'+id+'/photo',image,'PUT',204,'application')
  await api('applications/'+id+'/submit',{},'POST',204,'application')
  await wait(()=>db.eligible.findFirst({where:{application:id}}))
  async function allocate(){
    const job=await admin('admin/board-demo/runs',{request:randomUUID()},'POST',202)
    const run=await finish(admin,'board-demo',job.id)
    assert.equal(run.state,'COMPLETED')
    await wait(async()=>{
      const r=await fetch(exam+'mine/card',{headers})
      return r.ok&&(await r.json()).state==='READY'
    })
    return run
  }
  const login=await fetch(app+'login',{method:'POST',headers:{'x-portal':'1','content-type':'application/json'},body:JSON.stringify({email,password})})
  assert.equal(login.status,200)
  const headers={cookie:login.headers.get('set-cookie').split(';')[0]}
  const run=await allocate()
  const res=await fetch(exam+path,{headers})
  assert.equal(res.status,200)
  assert.equal(res.headers.get('content-type'),'application/pdf')
  assert.equal(res.headers.get('cache-control'),'no-store')
  const pdf=Buffer.from(await res.arrayBuffer())
  assert.ok(pdf.includes('Demo Card Holder')&&pdf.includes(id))
  const meta=await api('mine/card')
  assert.equal(meta.sha256,cards.sha(pdf))
  const {photo,link}=await decode(pdf)
  const original=await fetch(app+'applications/'+id+'/photo',{headers})
  assert.equal(original.status,200)
  assert.deepEqual(photo,Buffer.from(await original.arrayBuffer()))
  const token=link.split('/').at(-1)
  const verify='verify/'+token
  assert.deepEqual(await session()(verify),{valid:true})
  await other(path+'?candidate='+user.id,undefined,'GET',202)
  assert.deepEqual(await session()('verify/not-a-token',undefined,'GET',404),{valid:false})
  if(replace){
    const event={eventId:randomUUID(),producer:'exam-service',eventType:'exam.allocation.completed',schemaVersion:1,
      occurredAt:new Date().toISOString(),correlationId:randomUUID(),payload:{exam:'board-demo',run:run.id,version:run.version}}
    await Promise.all([cards.completion(event),cards.completion(event)])
    assert.equal(await db.cardCampaign.count({where:{run:run.id}}),1)
    const next=await allocate()
    await cards.completion({...event,eventId:randomUUID()})
    assert.deepEqual(await session()(verify,undefined,'GET',404),{valid:false})
    assert.equal((await api('mine/card')).version,next.version)
    assert.equal((await admin('admin/board-demo/cards')).run,next.id)
  }
  console.log('Verified candidate download, photograph and QR',email)
}
