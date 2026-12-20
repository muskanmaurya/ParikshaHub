import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {candidate,db,wait} from '../scenarios/support.mjs'

after(()=>db.$disconnect())
const fee=50000
const seeds=Array.from({length:10},(_,i)=>101+i)

// Allocate coverage slots, then vary the order, additional actions, fan-out and delays.
function sequence(seed){
  let x=seed
  function pick(n){
    x^=x<<13
    x^=x>>>17
    x^=x<<5
    return (x>>>0)%n
  }
  const actions=['pay','race','read','read','SUCCESS','SUCCESS','delayed','FAILED','PENDING']
  while(actions.length<19)actions.push(actions[pick(9)])
  for(let i=actions.length-1;i>0;i--){
    const j=pick(i+1)
    ;[actions[i],actions[j]]=[actions[j],actions[i]]
  }
  // Anchor simulated time with an undelayed receipt before measuring any advance.
  const first=actions.findIndex(a=>!['pay','race','read'].includes(a))
  if(actions[first]==='delayed'){
    const next=actions.indexOf('SUCCESS')
    actions[first]='SUCCESS'
    actions[next]='delayed'
  }
  actions.unshift(pick(2)?'race':'pay')
  return actions.map(kind=>kind==='race'?{kind,count:2+pick(4)}:
    kind==='delayed'?{kind:'SUCCESS',advance:[60,3600,7200][pick(3)]}:{kind})
}

// Independent oracle: timeout debits immediately but stays uncertain until success.
// Conflicting evidence before confirmation needs review. Confirmed payments are final.
function model(mode){
  const initial={success:'SUCCEEDED',failed:'FAILED',timeout:'UNKNOWN',pending:'PENDING'}[mode]
  return {outcome:initial,charges:Number(mode==='timeout'||mode==='success'),
    gateway:mode==='success'?'SUCCESS':mode==='failed'?'FAILED':'PENDING',
    receipts:[],elapsed:0,failedSignal:false}
}
function signal(m,action){
  m.elapsed+=(action.advance??0)*1000
  m.receipts.push([m.elapsed,action.kind])
  if(['SUCCEEDED','REVIEW'].includes(m.outcome)||action.kind==='PENDING')return
  if(action.kind==='FAILED'){
    m.failedSignal=true
    if(m.outcome==='PENDING'){m.gateway='FAILED';m.outcome='FAILED'}
  }else if(m.outcome==='FAILED'){
    m.outcome='REVIEW'
  }else{
    m.gateway='SUCCESS'
    m.charges=1
    m.outcome=m.failedSignal?'REVIEW':'SUCCEEDED'
  }
}

async function check(c,p,m){
  const paid=m.outcome==='SUCCEEDED'
  const stage=paid?'PAID':'SUBMITTED'
  const [app,state,gateway,ledger,events]=await Promise.all([
    db.application.findUniqueOrThrow({where:{id:c.id},include:{payment:{include:{receipts:true}}}}),
    c.read(),c.admin('admin/status/'+p.reference),
    db.ledger.findMany({where:{paymentId:p.id}}),
    db.outboxEvent.findMany({where:{envelope:{path:['aggregateId'],equals:c.id}}})
  ])
  assert.equal(gateway.ref,p.reference,'gateway operation identity')
  assert.equal(gateway.status,m.gateway,'authoritative gateway state')
  assert.equal(gateway.charges,m.charges,'gateway debit count')
  assert.equal(gateway.amount,fee,'gateway amount')
  assert.ok(gateway.charges*gateway.amount<=fee,'gateway debit exceeds fee')
  for(const a of [app,state]){
    assert.equal(a.stage,stage,'application eligibility')
    assert.equal(a.payment.id,p.id,'stable payment ID')
    assert.equal(a.payment.reference,p.reference,'stable gateway reference')
    assert.equal(a.payment.outcome,m.outcome,'payment outcome or stale regression')
    assert.equal(a.payment.amount,fee,'required fee')
  }
  const receipts=app.payment.receipts
  const first=Math.min(...receipts.map(r=>+r.sentAt))
  assert.deepEqual(receipts.map(r=>[r.sentAt-first,r.status]).sort(),m.receipts.slice().sort(),'callback multiset and simulated delays')
  assert.deepEqual(ledger.map(l=>[l.amount,l.reference]),paid?[[fee,p.reference]]:[],'exactly one settled fee iff paid')
  const byType=type=>events.filter(e=>e.envelope.eventType===type)
  assert.equal(byType('payment.requested').length,1,'one logical payment request')
  assert.equal(byType('payment.succeeded').length,Number(paid),'confirmation event count')
  assert.equal(state.history.filter(h=>h.transition==='payment.succeeded').length,Number(paid),'success history')
  const eligible=byType('eligibility.confirmed')
  assert.equal(eligible.length,Number(paid),'eligibility event count')
  if(paid){
    assert.equal(byType('payment.succeeded')[0].envelope.payload.paymentId,p.id,'confirmed payment')
    const e=eligible[0].envelope
    assert.deepEqual([e.payload.application,e.payload.candidate,e.payload.stage],[c.id,app.accountId,'PAID'],'eligible identity')
  }
}

for(const seed of seeds){
  const mode=['timeout','pending','success','failed','timeout'][(seed-101)%5]
  test('payment lifecycle seed '+seed+' '+mode,async()=>{
    const m=model(mode),history=[]
    let p,c
    try{
      c=await candidate(mode)
      await c.submit()
      for(const action of sequence(seed)){
        history.push(action)
        const prior=m.outcome
        if(action.kind==='pay'||action.kind==='race'){
          const replies=await Promise.all(Array.from({length:action.count??1},c.pay))
          p??=replies[0]
          for(const r of replies)assert.deepEqual([r.id,r.reference],[p.id,p.reference],'idempotent initiation')
          if(history.length===1){
            const result=mode==='timeout'?'TIMEOUT':'ACCEPTED'
            await wait('persisted charge '+result,()=>db.attempt.count({where:{paymentId:p.id,action:'CHARGE',result}}))
          }
        }else if(action.kind==='read'){
          assert.equal((await c.read()).stage,m.outcome==='SUCCEEDED'?'PAID':'SUBMITTED','repeated read')
        }else{
          await c.deliver(p.reference,action.kind,action.advance)
          signal(m,action)
        }
        if(history.length===1||prior!==m.outcome){
          await wait('settlement '+m.outcome,async()=>{
            const row=await db.payment.findUniqueOrThrow({where:{id:p.id}})
            return row.outcome===m.outcome
          })
        }
        await check(c,p,m)
      }
      console.log('seed',seed,'checked',history.length,'final',m.outcome,'callbacks',m.receipts.length)
    }catch(error){
      throw new Error('seed='+seed+' mode='+mode+' action='+history.length+' application='+c?.id+
        ' history='+JSON.stringify(history)+' invariant/action: '+error.message,{cause:error})
    }
  })
}
