import {candidate,db,wait,reviewer} from '../scenarios/support.mjs'
import assert from 'node:assert/strict'

try {
  const id=process.argv[2]
  if (!id) {
    const c=await candidate()
    await c.submit()
    const p=await c.pay()
    assert.equal((await c.read()).stage,'SUBMITTED')
    assert.equal(await db.ledger.count({where:{paymentId:p.id}}),0)
    await wait('durable outbox publication',()=>db.outboxEvent.count({
      where:{routingKey:'candidate.payment.requested.v1',envelope:{path:['payload','paymentId'],equals:p.id},publishedAt:{not:null}}
    }))
    console.log(p.id)
  } else {
    const paid=await wait('restart',async()=>{
      const p=await db.payment.findUniqueOrThrow({where:{id},include:{ledger:true,application:true}})
      return p.outcome==='SUCCEEDED' && p
    })
    assert.equal(paid.application.stage,'PAID')
    assert.equal(paid.ledger.amount,50000)
    assert.equal((await (await reviewer())('admin/status/'+paid.reference)).charges,1)
    console.log('PASS worker restart | charges=1 | ledger=50000 | application=PAID')
  }
} finally {await db.$disconnect()}
