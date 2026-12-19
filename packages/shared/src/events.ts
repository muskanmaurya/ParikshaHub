import { randomUUID } from 'node:crypto'
import { z } from 'zod'

export interface Clock { now(): Date }
export const systemClock: Clock = { now: () => new Date() }
export class TestClock implements Clock {
  constructor(private time: number) {}
  now() { return new Date(this.time) }
  advance(ms: number) { this.time += ms }
}

const name = z.string().min(1).max(200)
export const envelope = z.object({
  eventId: z.string().uuid(),
  eventType: name,
  schemaVersion: z.number().int().positive(),
  occurredAt: z.string().datetime(),
  producer: name,
  correlationId: name,
  causationId: z.string().uuid().optional(),
  aggregateId: name.optional(),
  aggregateVersion: z.number().int().nonnegative().optional(),
  payload: z.record(z.unknown())
}).passthrough()
export type Event = z.infer<typeof envelope>
export class PermanentFailure extends Error {}

export interface Sql {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>
  $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>
}

// Call with the transaction client used for the state change.
export async function enqueue(tx: Sql, event: Event, key: string) {
  const json = JSON.stringify(envelope.parse(event))
  const route = name.regex(/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/).parse(key)
  await tx.$executeRaw`INSERT INTO "OutboxEvent" ("eventId", envelope, "routingKey")
    VALUES (${event.eventId}::uuid, ${json}::jsonb, ${route})`
}

export async function once<T extends Sql>(tx: T, consumer: string, event: Event,
  apply: (tx: T) => Promise<void>) {
  const inserted = await tx.$executeRaw`INSERT INTO "ProcessedEvent" (consumer, "eventId")
    VALUES (${consumer}, ${event.eventId}::uuid) ON CONFLICT DO NOTHING`
  if (inserted) await apply(tx)
  return inserted === 1
}

type Row = {eventId: string, envelope: Event, routingKey: string, attempts: number}
export async function relayBatch(db: Sql, send: (row: Row) => Promise<void>,
  limit = 10, signal?: AbortSignal) {
  const token = randomUUID()
  // One atomic statement. The network is never inside a database transaction.
  const rows = await db.$queryRaw<Row[]>`WITH picked AS (
    SELECT "eventId" FROM "OutboxEvent"
    WHERE "publishedAt" IS NULL AND "nextAttempt" <= now()
      AND ("leaseUntil" IS NULL OR "leaseUntil" <= now())
    ORDER BY "nextAttempt", "createdAt", "eventId"
    LIMIT ${z.number().int().min(1).max(20).parse(limit)} FOR UPDATE SKIP LOCKED
  )
  UPDATE "OutboxEvent" o SET claim = ${token}::uuid,
    "leaseUntil" = now() + interval '120 seconds', attempts = attempts + 1
  FROM picked WHERE o."eventId" = picked."eventId" RETURNING o.*`

  for (const row of rows) {
    if (signal?.aborted) break
    try {
      await send(row)
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 300) : 'Publish failed'
      const delay = Math.min(60000, 500 * 2 ** Math.min(row.attempts - 1, 7))
      await db.$executeRaw`UPDATE "OutboxEvent" SET claim = NULL, "leaseUntil" = NULL,
        "lastError" = ${reason}, "nextAttempt" = now() + ${delay} * interval '1 millisecond'
        WHERE "eventId" = ${row.eventId}::uuid AND claim = ${token}::uuid`
      continue
    }
    await db.$executeRaw`UPDATE "OutboxEvent" SET "publishedAt" = now(), claim = NULL,
      "leaseUntil" = NULL, "lastError" = NULL
      WHERE "eventId" = ${row.eventId}::uuid AND claim = ${token}::uuid`
  }
  return rows.length
}
