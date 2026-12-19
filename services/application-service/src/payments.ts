import { consume, log, once, PermanentFailure, settings, supervise } from '@parikshahub/shared'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { Problem, db, gateway, lock, record, status } from './domain'
import type { Payment, Outcome } from '../generated/client'

const config = settings.parse({queue:'ph.candidate.reconciliation.v1',key:'candidate.#'})
const stop = new AbortController()
for (const name of ['SIGTERM','SIGINT']) process.once(name, () => {
  stop.abort()
  setTimeout(() => process.exit(1),8500).unref()
})

async function reconcile(p: Payment) {
  const fields = {paymentId:p.id, correlationId:p.correlationId}
  const action = p.outcome === 'PENDING' && !await db.attempt.count({where:{paymentId:p.id,action:'CHARGE'}})
    ? 'CHARGE' : 'QUERY'
  let result: string = 'UNAVAILABLE'
  try {
    if (action === 'CHARGE') {
      await gateway('charge',{ref:p.reference,amount:p.amount,mode:p.mode})
      result = 'ACCEPTED'
    } else {
      const response = await status(p.reference)
      result = response.status
      if (result === 'SUCCESS' && response.charges !== 1) result = 'CONFLICT'
    }
  } catch (error) {
    if (error instanceof Problem && error.code===404 && action==='QUERY') {
      // A missing operation may mean the original request never reached the gateway.
      await gateway('charge',{ref:p.reference,amount:p.amount,mode:p.mode})
      result = 'ACCEPTED'
    } else if (error instanceof Error && error.name === 'TimeoutError') result = 'TIMEOUT'
  }
  log.info({...fields,action,result},'Gateway observation')
  await db.$transaction(async tx => {
    const a = await lock(tx,p.applicationId)
    const current = a.payment!
    await tx.attempt.create({data:{paymentId:p.id,action,result}})
    if (a.stage === 'PAID' || current.outcome === 'FAILED') return
    const signals = await tx.receipt.findMany({where:{paymentId:p.id},select:{status:true}})
    let outcome: Outcome = current.outcome
    if (result === 'SUCCESS') {
      if (signals.some(s => s.status === 'FAILED')) outcome = 'REVIEW'
      else outcome = 'SUCCEEDED'
    } else if (result === 'FAILED') {
      outcome = signals.some(s => s.status === 'SUCCESS') ? 'REVIEW' : 'FAILED'
    } else if (result === 'CONFLICT') outcome = 'REVIEW'
    else if (result === 'TIMEOUT' || result === 'UNAVAILABLE') outcome = 'UNKNOWN'
    const paid = outcome === 'SUCCEEDED'
    if (paid) await tx.ledger.create({data:{paymentId:p.id,amount:p.amount,reference:p.reference}})
    const changed = outcome !== current.outcome
    const fast = result === 'ACCEPTED'
    await tx.payment.update({where:{id:p.id},data:{
      outcome, active: !paid && outcome !== 'FAILED' && outcome !== 'REVIEW',
      due:new Date(Date.now() + (fast ? 0 : 3000))
    }})
    if (changed) await record(tx,a.id,'payment.'+outcome.toLowerCase(),p.correlationId,paid?'PAID':undefined,p.id)
  })
}

async function poll() {
  while (!stop.signal.aborted) {
    try {
      // Claim only one job. Expiry permits recovery after abrupt termination.
      const [payment] = await db.$queryRaw<Payment[]>`UPDATE "Payment" SET due=now()+interval '15 seconds'
        WHERE id=(SELECT id FROM "Payment" WHERE active AND due<=now()
        ORDER BY due LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`
      if (!payment) await sleep(400)
      else await reconcile(payment)
    } catch (err) {
      log.error({type:err instanceof Error ? err.name : 'unknown'},'Reconciliation failed, lease will expire')
      await sleep(1000)
    }
  }
}

const subscription = supervise(process.env.AMQP_URL!,stop.signal,(model,signal,fail) =>
  consume(model,config,async event => {
    const data = z.object({applicationId:z.string().uuid(),paymentId:z.string().uuid().optional()}).safeParse(event.payload)
    if (!data.success || event.producer!=='application-service' || event.aggregateId!==data.data.applicationId)
      throw new PermanentFailure('Invalid application event')
    await db.$transaction(tx => once(tx,config.queue,event,async t => {
      if (event.eventType!=='payment.requested') return
      if (!data.data.paymentId) throw new PermanentFailure('Payment ID missing')
      await t.payment.updateMany({where:{id:data.data.paymentId,applicationId:data.data.applicationId,
        outcome:'PENDING',active:false},data:{active:true}})
    }))
  },signal,fail))
Promise.all([subscription,poll()]).finally(() => db.$disconnect())
