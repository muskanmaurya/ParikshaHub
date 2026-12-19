// Local synthetic gateway. SQLite is private to this process and survives restarts.
import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, createHmac } from 'node:crypto'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { z } from 'zod'
import shared from '@parikshahub/shared'

const path = '/app/runtime/key'
if (!existsSync(path)) writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' })
const key = readFileSync(path)
const db = new DatabaseSync('/app/gateway/demo.db')
db.exec(`CREATE TABLE IF NOT EXISTS operations(
  ref TEXT PRIMARY KEY, mode TEXT NOT NULL, amount INTEGER NOT NULL,
  status TEXT NOT NULL, charges INTEGER NOT NULL CHECK(charges IN (0,1)),
  calls INTEGER DEFAULT 1, epoch INTEGER NOT NULL, elapsed INTEGER DEFAULT 0)`)
const find = ref => db.prepare('SELECT * FROM operations WHERE ref=?').get(ref)
const app = express()
app.get('/health', (_, res) => res.sendStatus(200))
app.use(express.json({limit:'4kb'}))
app.use((req,res,next) => {
  if(req.get('authorization') !== 'Bearer '+key.toString('hex')) return res.sendStatus(403)
  next()
})
const input = z.object({
  ref:z.string().uuid(), amount:z.literal(50000),
  mode:z.enum(['success','failed','pending','timeout','conflict'])
}).strict()
app.post('/charge', (req,res) => {
  const {ref,amount,mode} = input.parse(req.body)
  const status = mode === 'success' ? 'SUCCESS' : mode === 'failed' ? 'FAILED' : 'PENDING'
  const charged = Number(mode === 'success' || mode === 'timeout')
  const prior = find(ref)
  if (prior && (prior.amount !== amount || prior.mode !== mode)) return res.sendStatus(409)
  db.prepare(`INSERT INTO operations(ref,mode,amount,status,charges,epoch) VALUES(?,?,?,?,?,?)
    ON CONFLICT(ref) DO UPDATE SET calls=calls+1`).run(ref,mode,amount,status,charged,Date.now())
  if (mode === 'timeout' && !prior) {
    // The debit has committed. The caller's shorter HTTP deadline will expire.
    setTimeout(() => res.end(), 4000).unref()
    return
  }
  res.status(202).json({ref})
})
app.get('/status/:ref',(req,res) => {
  const row = find(req.params.ref)
  if(!row) return res.sendStatus(404)
  res.json(row)
})
app.post('/deliver', async (req,res) => {
  const {ref, status, advance} = z.object({
    ref:z.string().uuid(), status:z.enum(['SUCCESS','FAILED','PENDING']),
    advance:z.number().int().min(0).max(86400)
  }).strict().parse(req.body)
  const op = find(ref)
  if(!op) return res.sendStatus(404)
  const next = op.mode === 'conflict' && status==='SUCCESS' ? 'FAILED' : op.status === 'PENDING' && op.mode !== 'timeout' ? status :
    op.mode === 'timeout' && status === 'SUCCESS' ? 'SUCCESS' : op.status
  db.prepare('UPDATE operations SET status=?,charges=max(charges,?),elapsed=elapsed+? WHERE ref=?')
    .run(next, Number(next==='SUCCESS'),advance*1000,ref)
  const clock = new shared.TestClock(op.epoch)
  clock.advance(find(ref).elapsed)
  const body = JSON.stringify({ref,amount:op.amount,status,sentAt:clock.now().toISOString()})
  const signature = createHmac('sha256',key).update(body).digest('hex')
  const response = await fetch('http://application-service:4001/gateway/callback',{
    method:'POST', headers:{'content-type':'application/json','x-signature':signature},
    body,signal:AbortSignal.timeout(5000)
  })
  res.sendStatus(response.ok ? 200 : 502)
})
app.use((error,req,res,next) => res.sendStatus(error instanceof z.ZodError ? 400 : 500))
app.listen(4010)
