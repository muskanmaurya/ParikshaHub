import { createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { PrismaClient, Prisma, type Stage, type Exam } from '../generated/client'
import { enqueue, systemClock, type Clock } from '@parikshahub/shared'

export const db = new PrismaClient()
export type Tx = Prisma.TransactionClient
export const examId = 'board-demo'
export const key = readFileSync('/app/runtime/key')
export const adminPassword = () => createHmac('sha256', key).update('local-reviewer').digest('hex').slice(0,24)
export const statuses = z.enum(['PENDING','FAILED','SUCCESS'])
export class Problem extends Error {
  constructor(public code: number, message: string) { super(message) }
}
export function checkWindow(exam: Exam, payment = false, clock: Clock = systemClock) {
  const time = clock.now()
  if (time < exam.opens || time >= (payment ? exam.payBy : exam.closes))
    throw new Problem(409, payment ? 'Payment window closed' : 'Application window closed')
}

export async function gateway(path: string, body?: object) {
  // Delivery waits for the simulator's 5s callback plus the normal transport budget.
  const timeoutMs = 1500 + (path === 'deliver' ? 5000 : 0)
  const result = await fetch('http://gateway:4010/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + key.toString('hex'), 'content-type':'application/json' },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs)
  })
  if (result.status===404) throw new Problem(404,'Unknown reference')
  if (!result.ok) throw new Error('Gateway unavailable')
  return result
}
export async function status(ref: string) {
  const result = await gateway('status/' + ref)
  return z.object({
    ref: z.literal(ref), amount: z.literal(50000), status: statuses,
    charges: z.number().int().min(0).max(1), calls: z.number().int()
  }).parse(await result.json())
}

// All mutations of an existing application lock this row before reading state.
export async function lock(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM "Application" WHERE id=${id}::uuid FOR UPDATE`
  return tx.application.findUniqueOrThrow({ where:{id}, include:{
    payment:true, photo:true, exam:true, account:{ select:{mode:true,waiver:true,profile:true} }
  }})
}
export async function record(tx: Tx, id: string, transition: string, correlationId: string,
  stage?: Stage, paymentId?: string) {
  const a = await tx.application.update({ where:{id}, data:{
    version:{increment:1}, stage, submittedAt: stage==='SUBMITTED'||stage==='WAIVED' ? systemClock.now() : undefined
  }})
  await tx.history.create({data:{applicationId:id,transition,version:a.version,correlationId}})
  await enqueue(tx, {
    eventId:randomUUID(), eventType:transition, schemaVersion:1,
    occurredAt:systemClock.now().toISOString(), producer:'application-service',
    correlationId, aggregateId:id, aggregateVersion:a.version,
    payload:{applicationId:id,examId:a.examId,stage:a.stage,...(paymentId ? {paymentId} : {})}
  }, 'candidate.' + transition + '.v1')
}
