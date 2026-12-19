import { connect, type Channel, type ConfirmChannel, type ConsumeMessage, type Options } from 'amqplib'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import pino from 'pino'
import { z } from 'zod'
import { relayBatch, type Sql, envelope, PermanentFailure, type Event } from './events'

export const log = pino({ name: 'events' })
export const settings = z.object({
  exchange: z.string().min(1).default('ph.events'),
  queue: z.string().min(1).max(160),
  key: z.string().min(1),
  delays: z.array(z.number().int().min(1).max(86400000)).min(1).max(10).default([1000,5000,30000]),
  maxAttempts: z.number().int().min(1).max(20).default(4),
  concurrency: z.number().int().min(1).max(32).default(1),
  prefetch: z.number().int().min(1).max(100).default(1)
})
export type Config = z.infer<typeof settings>
// Deploy separate consumer pools so that urgent work has reserved capacity.
export function priorityLane(base: Config, lane: 'urgent' | 'bulk'): Config {
  return settings.parse({ ...base, key: base.key + '.' + lane, queue: base.queue + '.' + lane })
}

const quorum = { 'x-queue-type': 'quorum' }
export async function topology(ch: Channel, c: Config) {
  await ch.assertExchange(c.exchange, 'topic', { durable: true })
  await ch.assertQueue(c.queue + '.dead', { durable: true, arguments: quorum })
  const reliable = { ...quorum, 'x-overflow': 'reject-publish',
    'x-dead-letter-strategy': 'at-least-once', 'x-dead-letter-exchange': '' }
  await ch.assertQueue(c.queue, { durable: true, arguments: {
    ...reliable, 'x-dead-letter-routing-key': c.queue + '.dead'
  }})
  await ch.bindQueue(c.queue, c.exchange, c.key)
  for (const delay of new Set(c.delays)) {
    await ch.assertQueue(c.queue + '.retry.' + delay, { durable: true, arguments: {
      ...reliable, 'x-message-ttl': delay, 'x-dead-letter-routing-key': c.queue
    }})
  }
}

// One outstanding send per channel. Mandatory returns precede their confirms.
export function publisher(ch: ConfirmChannel) {
  let tail = Promise.resolve()
  let failed = false
  async function send(exchange: string, key: string, data: Buffer, props: Options.Publish) {
    if (failed) throw new Error('Publisher unavailable')
    let returned = false
    const mark = () => { returned = true }
    ch.on('return', mark)
    const abort = new AbortController()
    let timer: NodeJS.Timeout | undefined
    try {
      let writable = true
      const ack = new Promise<void>((resolve, reject) => {
        writable = ch.publish(exchange, key, data, { ...props, mandatory: true, persistent: true },
          (error: Error | null) => error ? reject(error) : resolve())
      })
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Confirm timeout')), 5000)
      })
      await Promise.race([Promise.all([ack, writable ? undefined : once(ch, 'drain', { signal: abort.signal })]), timeout])
    } catch (error) {
      failed = true
      void ch.close().catch(() => log.warn('Confirm channel already closed'))
      throw error
    } finally {
      clearTimeout(timer)
      abort.abort()
      ch.off('return', mark)
    }
    if (returned) throw new Error('Unroutable publication')
  }
  return (exchange: string, key: string, data: Buffer, props: Options.Publish = {}) => {
    const result = tail.then(() => send(exchange, key, data, props))
    tail = result.catch(() => undefined)
    return result
  }
}
export type Send = ReturnType<typeof publisher>

export function publishEvent(send: Send, exchange: string, event: Event, key: string) {
  return send(exchange, key, Buffer.from(JSON.stringify(envelope.parse(event))), {
    messageId: event.eventId, correlationId: event.correlationId, contentType: 'application/json'
  })
}

export type Handler = (event: Event, attempt: number, redelivered: boolean) => Promise<void>
async function processOne(ch: Channel, send: Send, c: Config, msg: ConsumeMessage, handle: Handler) {
  const headers = msg.properties.headers ?? {}
  const count = headers['ph-attempt'] ?? 1
  let attempt = 1
  let event: Event | undefined
  try {
    try {
      attempt = z.number().int().min(1).max(c.maxAttempts).parse(count)
      event = envelope.parse(JSON.parse(msg.content.toString()))
    } catch { throw new PermanentFailure('Invalid envelope') }
    if (event.schemaVersion !== 1) throw new PermanentFailure('Unsupported version')
    await handle(event, attempt, msg.fields.redelivered)
    log.info({ eventId: event.eventId, correlationId: event.correlationId, attempt, queue: c.queue }, 'Committed')
  } catch (error) {
    const dead = error instanceof PermanentFailure || attempt >= c.maxAttempts
    const target = dead ? c.queue + '.dead' : c.queue + '.retry.' + c.delays[Math.min(attempt - 1, c.delays.length - 1)]
    const reason = error instanceof PermanentFailure ? error.message : 'Handler failed'
    const eventId = event?.eventId ?? msg.properties.messageId
    const correlationId = event?.correlationId ?? msg.properties.correlationId
    log.warn({ eventId, correlationId, attempt, target, reason }, 'Handoff')
    await send('', target, msg.content, { messageId: eventId, correlationId,
      contentType: msg.properties.contentType, headers: {
        ...headers, 'ph-original-key': headers['ph-original-key'] ?? msg.fields.routingKey,
        'ph-attempt': dead ? attempt : attempt + 1, 'ph-error': reason,
        'ph-failed-at': new Date().toISOString()
      } })
  }
  ch.ack(msg)
}

type Model = Awaited<ReturnType<typeof connect>>
export async function consume(model: Model, c: Config, handle: Handler, signal: AbortSignal,
  fail: (err: unknown) => void) {
  const pending = new Set<Promise<void>>()
  const channels: Array<() => Promise<unknown>> = []
  for (let i = 0; i < c.concurrency; i++) {
    const ch = await model.createChannel()
    const pub = await model.createConfirmChannel()
    for (const channel of [ch, pub]) {
      channel.on('error', fail)
      channel.on('close', () => { if (!signal.aborted) fail(new Error('Channel closed')) })
    }
    const send = publisher(pub)
    await topology(ch, c)
    await ch.prefetch(c.prefetch)
    // Serialize each slot even when the broker buffers additional deliveries.
    let slot = Promise.resolve()
    const result = await ch.consume(c.queue, msg => {
      if (!msg) return fail(new Error('Consumer cancelled'))
      if (signal.aborted) return
      slot = slot.then(async () => {
        if (!signal.aborted) await processOne(ch, send, c, msg, handle)
      }).catch(fail)
      const work = slot
      pending.add(work)
      void work.finally(() => pending.delete(work))
    }, { noAck: false })
    channels.push(() => ch.cancel(result.consumerTag))
  }
  log.info({ queue: c.queue, slots: c.concurrency }, 'Consuming')
  await stopped(signal)
  await Promise.allSettled(channels.map(cancel => cancel()))
  await Promise.allSettled(pending)
}

export function stopped(signal: AbortSignal) {
  return signal.aborted ? Promise.resolve() : once(signal, 'abort').then(() => undefined)
}

export async function supervise(url: string, stop: AbortSignal,
  run: (model: Model, signal: AbortSignal, fail: (err: unknown) => void) => Promise<void>) {
  let delay = 500
  while (!stop.aborted) {
    const session = new AbortController()
    const end = () => session.abort()
    const fail = (err: unknown) => {
      if (!session.signal.aborted) log.error({ reason: err instanceof Error ? err.message : 'Disconnected' }, 'Session failed')
      end()
    }
    stop.addEventListener('abort', end)
    let model: Model | undefined
    const started = Date.now()
    try {
      model = await connect(url + (url.includes('?') ? '&' : '?') + 'heartbeat=10', { timeout: 5000 })
      model.on('error', fail)
      model.on('close', () => fail(new Error('Connection closed')))
      if (!session.signal.aborted) await run(model, session.signal, fail)
    } catch (error) { fail(error) }
    finally {
      end()
      stop.removeEventListener('abort', end)
      if (model) await model.close().catch(() => log.warn('Session already closed'))
    }
    if (stop.aborted) break
    if (Date.now() - started > 30000) delay = 500
    await sleep(delay + Math.random() * 200, undefined, { signal: stop }).catch(() => undefined)
    delay = Math.min(delay * 2, 15000)
  }
}

export async function relay(db: Sql, model: Model, exchange: string, signal: AbortSignal,
  fail: (err: unknown) => void) {
  const ch = await model.createConfirmChannel()
  ch.on('error', fail)
  ch.on('close', () => fail(new Error('Relay closed')))
  await ch.assertExchange(exchange, 'topic', { durable: true })
  const send = publisher(ch)
  log.info({ exchange }, 'Relaying')
  while (!signal.aborted) {
    const size = await relayBatch(db, async row => {
      const fields = { eventId: row.eventId, correlationId: row.envelope.correlationId, attempt: row.attempts }
      try {
        await publishEvent(send, exchange, row.envelope, row.routingKey)
        log.info(fields, 'Confirmed')
      } catch (error) {
        log.error(fields, 'Pending retry')
        throw error
      }
    }, 10, signal)
    if (!size) await sleep(1000)
  }
}
