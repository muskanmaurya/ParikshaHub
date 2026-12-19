import shared from '@parikshahub/shared'
import { z } from 'zod'

const { supervise, relay, settings, consume, once, PermanentFailure, log } = shared
const env = process.env
const mode = z.enum(['relay', 'probe']).parse(process.argv[2])
const service = z.enum(['application-service','exam-service','evaluation-service','publication-service']).parse(env.SERVICE)
const { PrismaClient } = await import('../services/' + service + '/generated/client/index.js')
const db = new PrismaClient()
const stop = new AbortController()
for (const signal of ['SIGTERM','SIGINT']) process.once(signal, () => {
  stop.abort()
  setTimeout(() => process.exit(1), 8500).unref()
})
const config = settings.parse({
  queue: 'ph.infra.probe.v1', key: 'infra.probe.v1',
  delays: env.RETRY_MS?.split(',').map(Number),
  maxAttempts: Number(env.MAX_ATTEMPTS ?? 4),
  concurrency: Number(env.CONCURRENCY ?? 1),
  prefetch: Number(env.PREFETCH ?? 1)
})
const probe = z.object({ label: z.string().max(100) })
async function handle(event) {
  if (event.eventType !== 'infra.probe' || !probe.safeParse(event.payload).success)
    throw new PermanentFailure('Invalid probe')
  await db.$transaction(tx => once(tx, config.queue, event, async () => {
    // The committed inbox receipt is the only effect of this diagnostic.
  }))
}
log.info({ service, mode }, 'Starting')
try {
  await supervise(z.string().url().parse(env.AMQP_URL), stop.signal, (model, signal, fail) =>
    mode === 'relay' ? relay(db, model, config.exchange, signal, fail)
      : consume(model, config, handle, signal, fail))
} finally {
  await db.$disconnect()
}
