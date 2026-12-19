import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import sharp from 'sharp'
import domain from '../services/application-service/dist/domain.js'
export const {db,adminPassword,checkWindow} = domain
export const photo = await sharp({create:{width:60,height:80,channels:3,background:'#327393'}}).png().toBuffer()
export const details = {name:'Synthetic Applicant',birth:'2000-01-01',districts:[1,2,3],ground:false,scribe:false}
export function client(){
  let cookie=''
  return async (path,body,expected=200,method=body?'POST':'GET',extra={})=>{
    const binary=Buffer.isBuffer(body)
    const response=await fetch('http://application-service:4001/'+path,{
      method,headers:{cookie,'x-portal':'1',...(body?{'content-type':binary?'image/png':'application/json'}:{}),...extra},
      body:binary?body:JSON.stringify(body),signal:AbortSignal.timeout(10000)
    })
    const set=response.headers.get('set-cookie')
    if(set) cookie=set.split(';')[0]
    const text=await response.text()
    assert.equal(response.status,expected,path+' returned '+response.status+' '+(response.ok?'':text.slice(0,150)))
    return response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text
  }
}
export async function reviewer(){
  const admin=client()
  await admin('login',{email:'reviewer@example.test',password:adminPassword()})
  return admin
}
export async function candidate(mode='success',waiver=false){
  const api=client(), admin=await reviewer()
  const email=randomUUID()+'@example.test', password=randomUUID()
  await api('register',{email,password})
  await admin('admin/configure',{email,waiver,mode},204)
  const {id}=await api('applications',details,201)
  const base='applications/'+id
  const read=async()=> (await api('applications')).application
  const submit=async()=>{
    await api(base+'/photo',photo,204,'PUT')
    await api(base+'/submit',{},204)
  }
  const pay=()=>api(base+'/pay',{},202)
  const deliver=(ref,status='SUCCESS',advance=0)=>admin('admin/deliver',{ref,status,advance},204)
  return {api,admin,id,base,read,submit,pay,deliver,email,password}
}
export async function wait(label,fn,ms=35000){
  const end=Date.now()+ms
  do {
    const v=await fn()
    if(v) return v
    await sleep(250)
  } while(Date.now()<end)
  throw Error('Timed out: '+label)
}
export async function scenario(){
  const c=await candidate('timeout')
  await c.submit()
  const {id,reference}=await c.pay()
  const payment=()=>db.payment.findUniqueOrThrow({where:{id},include:{
    ledger:true,attempts:true,receipts:{orderBy:{sentAt:'asc'}}
  }})
  await wait('timeout',async()=> (await payment()).attempts.some(a=>a.result==='TIMEOUT'))
  const before=await payment()
  assert.equal(before.outcome,'UNKNOWN')
  assert.equal(before.ledger,null)
  assert.equal((await c.read()).stage,'SUBMITTED')
  const gateway=()=>c.admin('admin/status/'+reference)
  assert.equal((await gateway()).charges,1)
  console.log('TIMEOUT | debit=1 | local=UNKNOWN | ledger=0')
  await c.deliver(reference)
  await wait('first confirmation',async()=> (await c.read()).stage==='PAID')
  const first=await payment()
  assert.equal(first.receipts.length,1)
  assert.equal(first.ledger.amount,50000)
  console.log('SUCCESS #1 | application=PAID | ledger=50000 paise')
  await c.deliver(reference,'SUCCESS',3600)
  const final=await payment(), state=await c.read(), external=await gateway()
  assert.equal(final.receipts.length,2)
  assert.ok(final.receipts.every(r=>r.status==='SUCCESS'))
  assert.equal(final.receipts[1].sentAt-final.receipts[0].sentAt,3600000)
  assert.equal(final.outcome,'SUCCEEDED')
  assert.equal(state.stage,'PAID')
  assert.deepEqual(final.ledger,first.ledger)
  assert.equal(final.ledger.reference,reference)
  assert.equal(await db.ledger.count({where:{paymentId:id}}),1)
  assert.equal(await db.payment.count({where:{applicationId:c.id}}),1)
  assert.equal(external.charges,1)
  assert.equal(external.amount,50000)
  assert.equal(external.status,'SUCCESS')
  assert.equal(state.history.filter(h=>h.transition==='payment.succeeded').length,1)
  const events=await db.outboxEvent.findMany({where:{envelope:{path:['aggregateId'],equals:c.id}}})
  const success=events.filter(e=>e.envelope.eventType==='payment.succeeded')
  assert.equal(success.length,1)
  assert.equal(success[0].envelope.correlationId,final.correlationId)
  await wait('consumed success',()=>db.processedEvent.count({where:{eventId:success[0].eventId,consumer:'ph.candidate.reconciliation.v1'}}))
  console.log('SUCCESS #2 | simulated +3600s | receipts=2 | charges=1 | ledger=1 | success events=1')
  console.log('PASS Scenario 1 | application='+c.id)
}
