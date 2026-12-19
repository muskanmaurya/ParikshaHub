import express, { type ErrorRequestHandler } from 'express'
import pino from 'pino'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { connect } from 'amqplib'
import { createClient } from 'redis'

const schema = z.object({
  PORT: z.coerce.number().int().positive().max(65535),
  DATABASE_URL: z.string().url().startsWith('postgresql://'),
  REDIS_URL: z.string().url().startsWith('redis://'),
  AMQP_URL: z.string().url().startsWith('amqp://'),
  STORAGE_HOST: z.string().regex(/^[a-z0-9.-]+$/i)
})

type Checks = Record<string, () => Promise<unknown>>

export function createApp(service: string, database: Checks[string]) {
  const env = schema.parse(process.env)
  const log = pino({ name: service })
  const app = express()
  app.disable('x-powered-by')
  app.locals.port = env.PORT
  app.locals.log = log

  app.use((req, res, next) => {
    const supplied = req.get('x-correlation-id')
    const correlationId = supplied && /^[\w.-]{1,100}$/.test(supplied) ? supplied : randomUUID()
    res.locals.log = log.child({ correlationId })
    res.set('x-correlation-id', correlationId)
    res.on('finish', () => res.locals.log.info({ method: req.method, path: req.path, status: res.statusCode }))
    next()
  })

  const checks: Checks = {
    database,
    async rabbitmq() {
      const connection = await connect(env.AMQP_URL, { timeout: 2000 })
      connection.on('error', () => log.warn('AMQP probe disconnected'))
      await connection.close()
    },
    async redis() {
      const client = createClient({ url: env.REDIS_URL, socket: { connectTimeout: 2000, reconnectStrategy: false } })
      client.on('error', () => log.warn('Redis probe disconnected'))
      try {
        await client.connect()
        if (await client.ping() !== 'PONG') throw new Error('Redis ping failed')
      } finally {
        if (client.isOpen) client.destroy()
      }
    },
    async minio() {
      const response = await fetch('http://' + env.STORAGE_HOST + ':9000/minio/health/ready', {
        signal: AbortSignal.timeout(2000)
      })
      if (!response.ok) throw new Error('Storage unavailable')
    }
  }

  app.get('/health', (_, res) => res.json({ service, status: 'ok' }))
  app.get('/ready', async (_, res) => {
    const entries = await Promise.all(Object.entries(checks).map(async ([name, probe]) => {
      const timeout = AbortSignal.timeout(3500)
      try {
        await Promise.race([probe(), new Promise((_, reject) => timeout.onabort = reject)])
        return [name, true] as const
      } catch {
        res.locals.log.warn({ dependency: name }, 'Probe failed')
        return [name, false] as const
      }
    }))
    const ready = entries.every(([, ok]) => ok)
    res.status(ready ? 200 : 503).json({ service, ready, checks: Object.fromEntries(entries) })
  })

  const handleError: ErrorRequestHandler = (error, _, res, next) => {
    res.locals.log.error({ type: error?.name }, 'Request failed')
    if (res.headersSent) return next(error)
    res.status(500).json({ error: 'Internal server error' })
  }
  app.use(handleError)
  return app
}

export function start(app: express.Express, disconnect: () => Promise<void>) {
  const { port, log } = app.locals
  const server = app.listen(port, () => log.info({ port }, 'Listening'))
  const stop = () => {
    setTimeout(() => process.exit(1), 9000).unref()
    server.close(async () => {
      await disconnect()
      log.info('Stopped')
    })
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

export * from './events'
export * from './rabbit'

import { settings, topology } from './rabbit'
export const eligibilityQueue=settings.parse({queue:'ph.exam.eligibility.v1',key:'eligibility.confirmed.v1'})
export const allocationQueue=settings.parse({queue:'ph.exam.allocate.v1',key:'exam.allocation.requested.v1'})
export const completedQueue=settings.parse({queue:'ph.exam.completed.v1',key:'exam.allocation.completed.v1'})
export async function prepareAllocationQueues(url:string){
  const conn=await connect(url,{timeout:5000})
  try{
    const channel=await conn.createChannel()
    for(const q of [eligibilityQueue,allocationQueue,completedQueue])await topology(channel,q)
  }finally{await conn.close()}
}
export const scanQueue=settings.parse({queue:'ph.evaluation.ingest.v1',key:'scan.sheet.stored.v1'})
export const scoringQueue=settings.parse({queue:'ph.evaluation.scoring.v1',key:'scan.sheet.ready.v1'})
export const resultQueue=settings.parse({queue:'ph.publication.calculations.v1',key:'evaluation.*.completed.v1'})
export async function prepareScanQueues(url:string){
  const conn=await connect(url,{timeout:5000})
  try{
    const channel=await conn.createChannel()
    for(const q of [scanQueue,scoringQueue,resultQueue])await topology(channel,q)
  }finally{await conn.close()}
}
