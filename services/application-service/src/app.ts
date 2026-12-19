import { readFileSync } from 'node:fs'
import express, { type ErrorRequestHandler, type Request } from 'express'
import { randomBytes, createHash, createHmac, timingSafeEqual, scrypt, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { Client } from 'minio'
import { z } from 'zod'
import { createApp, systemClock } from '@parikshahub/shared'
import { db, adminPassword, examId, checkWindow, lock, record, Problem, gateway, status, statuses, key } from './domain'

export const app = createApp('application-service', () => db.$queryRaw`SELECT 1`)
export const disconnect = () => db.$disconnect()
const api = express.Router()
const storage = new Client({endPoint:'minio',port:9000,useSSL:false,
  accessKey:'portal-photos',secretKey:readFileSync('/app/photo-access/key','utf8'),region:'us-east-1'})
const bucket = 'candidate-photos'
const hash = (input: string | Buffer) => createHash('sha256').update(input).digest('hex')
const derive = promisify(scrypt)
async function passwordHash(password: string, salt=randomBytes(16).toString('hex')) {
  const value = await derive(password,salt,64) as Buffer
  return salt + ':' + value.toString('hex')
}
export async function seed() {
  await db.exam.upsert({where:{id:examId},update:{},create:{
    id:examId,title:'State recruitment examination', opens:new Date('2026-01-01T00:00:00Z'),
    closes:new Date('2030-01-01T00:00:00Z'),payBy:new Date('2030-01-02T00:00:00Z')
  }})
  const candidatePassword=process.env.DEMO_CANDIDATE_PASSWORD===undefined
    ? 'Candidate-demo-2026'
    : z.string().regex(/^[0-9a-f]{48}$/).parse(process.env.DEMO_CANDIDATE_PASSWORD)
  for (const admin of [true,false]) {
    const email = admin ? 'reviewer@example.test' : 'candidate@example.test'
    await db.account.upsert({where:{email},update:{},create:{
      email,admin,passwordHash:await passwordHash(admin ? adminPassword() : candidatePassword)
    }})
  }
}
const credentials = z.object({
  email:z.string().trim().email().max(254).toLowerCase(), password:z.string().min(10).max(128)
}).strict()
const id = z.string().uuid()
const details = z.object({
  name:z.string().trim().min(2).max(100),
  birth:z.string().date().refine(v => v < systemClock.now().toISOString().slice(0,10),'Enter a past date'),
  ground:z.boolean(),scribe:z.boolean(),
  districts:z.array(z.number().int().min(1).max(30)).length(3).refine(a => new Set(a).size===3,'Choose three different districts')
}).strict()
const token = (req:Request) => hash(/(?:^|; *)ph_session=([a-f0-9]{64})(?:;|$)/.exec(req.get('cookie')??'')?.[1] ?? '')
const cookie = {httpOnly:true,sameSite:'strict' as const,secure:process.env.COOKIE_SECURE==='true',path:'/'}
const empty = z.object({}).strict()
const publicAccount = {id:true,email:true,admin:true}
const notFound = () => new Problem(404,'Application not found')

api.use((req,res,next) => {
  res.set('Cache-Control','no-store')
  res.locals.cid = res.get('x-correlation-id')
  next()
})
api.post('/internal/card-sources',express.json({limit:'12kb'}),async(req,res)=>{
  const given=Buffer.from(req.get('authorization')??'')
  const secret=Buffer.from('Bearer '+readFileSync('/app/card-auth/key','utf8'))
  if(given.length!==secret.length||!timingSafeEqual(given,secret))return res.sendStatus(403)
  const ids=z.array(id).min(1).max(16).parse(req.body)
  const rows=await db.application.findMany({where:{id:{in:ids},examId,stage:{in:['WAIVED','PAID']}},
    select:{id:true,version:true,accountId:true,account:{select:{profile:{select:{name:true}}}},photo:true}})
  if(rows.length!==ids.length)throw new Problem(409,'Unavailable card input')
  const results=await Promise.all(rows.map(async row=>{
    if(!row.photo||!row.account.profile)throw new Problem(409,'Unavailable card input')
    const stream=await storage.getObject(bucket,row.photo.object)
    const chunks:Buffer[]=[]
    for await(const chunk of stream)chunks.push(chunk)
    const image=Buffer.concat(chunks)
    if(hash(image)!==row.photo.sha256)throw new Problem(409,'Photo integrity error')
    return {application:row.id,candidate:row.accountId,version:row.version,name:row.account.profile.name,
      photo:image.toString('base64'),photoHash:row.photo.sha256}
  }))
  res.json(results)
})
api.post('/gateway/callback',express.raw({type:'application/json',limit:'4kb'}),async(req,res) => {
  const signature = Buffer.from(req.get('x-signature')??'','hex')
  if (!Buffer.isBuffer(req.body) || signature.length!==32 ||
    !timingSafeEqual(signature,createHmac('sha256',key).update(req.body).digest()))
    throw new Problem(403,'Invalid signature')
  const data = z.object({ref:id,amount:z.literal(50000),status:statuses,sentAt:z.string().datetime()})
    .strict().parse(JSON.parse(req.body.toString()))
  const payment = await db.payment.findUniqueOrThrow({where:{reference:data.ref}})
  await db.$transaction(async tx => {
    const a = await lock(tx,payment.applicationId)
    await tx.receipt.create({data:{paymentId:payment.id,status:data.status,sentAt:new Date(data.sentAt)}})
    if (a.stage==='PAID') return
    if (a.payment?.outcome==='FAILED' && data.status==='SUCCESS') {
      await tx.payment.update({where:{id:payment.id},data:{outcome:'REVIEW'}})
      await record(tx,a.id,'payment.review',payment.correlationId,undefined,payment.id)
    } else if (a.payment?.active) {
      await tx.payment.update({where:{id:payment.id},data:{due:new Date()}})
    }
  })
  res.sendStatus(204)
})
api.use((req,res,next) => {
  if (req.method!=='GET' && req.get('x-portal')!=='1') throw new Problem(403,'Missing portal header')
  next()
})
api.use(express.json({limit:'12kb'}))
api.get('/exam',async(_,res) => {res.json(await db.exam.findUniqueOrThrow({where:{id:examId}}))})
for (const action of ['register','login']) {
  api.post('/'+action,async(req,res) => {
    const {email,password} = credentials.parse(req.body)
    const user = action==='register'
      ? await db.account.create({data:{email,passwordHash:await passwordHash(password)}})
      : await db.account.findUnique({where:{email}})
    if (action==='login') {
      const encoded = await passwordHash(password,user?.passwordHash.split(':')[0])
      if (!user || !timingSafeEqual(Buffer.from(user.passwordHash),Buffer.from(encoded)))
        throw new Problem(401,'Email or password incorrect')
    }
    if (!user) throw new Problem(401,'Sign in required')
    const secret = randomBytes(32).toString('hex')
    const maxAge = 8*3600000
    await db.session.create({data:{accountId:user.id,digest:hash(secret),expires:new Date(Date.now()+maxAge)}})
    res.cookie('ph_session',secret,{...cookie,maxAge}).json({id:user.id,email,admin:user.admin})
  })
}
api.use(async(req,res,next) => {
  const session = await db.session.findUnique({where:{digest:token(req)},include:{account:{select:publicAccount}}})
  if (!session || session.expires<=new Date()) throw new Problem(401,'Sign in required')
  res.locals.user = session.account
  next()
})
api.get('/me',(_,res) => {res.json(res.locals.user)})
api.post('/logout',async(req,res) => {
  empty.parse(req.body)
  await db.session.deleteMany({where:{digest:token(req)}})
  res.clearCookie('ph_session',cookie).sendStatus(204)
})
api.use('/admin',(req,res,next) => {
  if (!res.locals.user.admin) throw new Problem(403,'Reviewer access required')
  next()
})
api.get('/admin/demo-candidate',async(_,res)=>{
  res.json(await db.account.findFirstOrThrow({where:{email:'candidate@example.test',admin:false},select:{id:true}}))
})
api.post('/admin/configure',async(req,res) => {
  const body = z.object({email:credentials.shape.email,waiver:z.boolean(),
    mode:z.enum(['success','pending','timeout','failed','conflict'])}).strict().parse(req.body)
  await db.account.update({where:{email:body.email,admin:false},data:{mode:body.mode,waiver:body.waiver}})
  res.sendStatus(204)
})
api.post('/admin/deliver',async(req,res) => {
  const input = z.object({ref:id,status:statuses,advance:z.number().int().min(0).max(86400)}).strict().parse(req.body)
  await gateway('deliver',input)
  res.sendStatus(204)
})
api.get('/admin/status/:ref',async(req,res) => {res.json(await status(id.parse(req.params.ref)))})
api.use((req,res,next) => {
  if(res.locals.user.admin) throw new Problem(403,'Candidate account required')
  next()
})

api.get('/applications',async(_,res) => {
  const accountId:string = res.locals.user.id
  const account = await db.account.findUniqueOrThrow({where:{id:accountId},select:{profile:true,waiver:true,
    applications:{where:{examId},select:{id:true,stage:true,districts:true,submittedAt:true,
      photo:{select:{sha256:true}},payment:{select:{id:true,outcome:true,amount:true,reference:true}},
      history:{select:{transition:true,at:true},orderBy:{version:'asc'}}}}
  }})
  const {applications,...rest} = account
  res.json({...rest,application:applications[0]??null})
})

api.post('/applications',async(req,res) => {
  const {districts,...profile} = details.parse(req.body)
  const accountId:string = res.locals.user.id
  const result = await db.$transaction(async tx => {
    checkWindow(await tx.exam.findUniqueOrThrow({where:{id:examId}}))
    const draft = await tx.application.create({data:{examId,accountId,districts}})
    await tx.profile.create({data:{accountId,...profile}})
    await record(tx,draft.id,'application.created',res.locals.cid)
    return {id:draft.id}
  })
  res.status(201).json(result)
})
api.use('/applications/:id',async(req,res,next) => {
  const application = await db.application.findFirst({where:{id:id.parse(req.params.id),accountId:res.locals.user.id}})
  if (!application) throw notFound()
  res.locals.application = application
  next()
})
api.put('/applications/:id',async(req,res) => {
  const {districts,...profile} = details.parse(req.body)
  await db.$transaction(async tx => {
    const a = await lock(tx,res.locals.application.id)
    checkWindow(a.exam)
    if (a.stage!=='DRAFT') throw new Problem(409,'Submitted applications are locked')
    await tx.profile.update({where:{accountId:a.accountId},data:profile})
    await tx.application.update({where:{id:a.id},data:{districts}})
    await record(tx,a.id,'application.updated',res.locals.cid)
  })
  res.sendStatus(204)
})
api.put('/applications/:id/photo',express.raw({type:['image/jpeg','image/png'],limit:'1mb'}),async(req,res) => {
  const current = res.locals.application
  if (current.stage!=='DRAFT') throw new Problem(409,'Photo locked')
  if (!Buffer.isBuffer(req.body)) throw new Problem(400,'Choose a PNG or JPEG image')
  let bytes:Buffer
  try {
    const image = sharp(req.body,{limitInputPixels:16000000,failOn:'warning'})
    const meta = await image.metadata()
    if ('image/'+meta.format!==req.get('content-type')) throw Error()
    bytes = await image.rotate().resize({width:900,height:900,fit:'inside',withoutEnlargement:true}).jpeg().toBuffer()
  } catch { throw new Problem(400,'Invalid JPEG or PNG photograph') }
  const object = randomUUID()+'.jpg'
  await storage.putObject(bucket,object,bytes,bytes.length,{'Content-Type':'image/jpeg'})
  await db.$transaction(async tx => {
    const a = await lock(tx,current.id)
    checkWindow(a.exam)
    if (a.stage!=='DRAFT') throw new Problem(409,'Photo locked')
    const data = {object,sha256:hash(bytes),bytes:bytes.length,uploadedAt:new Date()}
    await tx.photo.upsert({where:{applicationId:a.id},create:{applicationId:a.id,...data},update:data})
    await record(tx,a.id,'application.photographed',res.locals.cid)
  })
  res.sendStatus(204)
})
api.get('/applications/:id/photo',async(_,res) => {
  const photo = await db.photo.findUniqueOrThrow({where:{applicationId:res.locals.application.id}})
  const file = await storage.getObject(bucket,photo.object)
  res.type('jpeg').set('X-Content-Type-Options','nosniff')
  file.on('error',()=>res.destroy()).pipe(res)
})
api.post('/applications/:id/submit',async(req,res) => {
  empty.parse(req.body)
  await db.$transaction(async tx => {
    const a = await lock(tx,res.locals.application.id)
    checkWindow(a.exam)
    if(a.stage!=='DRAFT') throw new Problem(409,'Application already submitted')
    if(!a.photo || !a.account.profile) throw new Problem(409,'Complete details and photo before submission')
    const {accountId,...profile} = a.account.profile
    details.parse({...profile,districts:a.districts})
    const waived = a.account.waiver
    await record(tx,a.id,waived?'application.waived':'application.submitted',res.locals.cid,waived?'WAIVED':'SUBMITTED')
  })
  res.sendStatus(204)
})
api.post('/applications/:id/pay',async(req,res) => {
  empty.parse(req.body)
  const result = await db.$transaction(async tx => {
    const a = await lock(tx,res.locals.application.id)
    if(a.payment) return {id:a.payment.id,reference:a.payment.reference}
    if(a.stage!=='SUBMITTED') throw new Problem(409,'Payment requires a submitted, fee-paying application')
    checkWindow(a.exam,true)
    const p = await tx.payment.create({data:{applicationId:a.id,mode:a.account.mode,reference:randomUUID(),correlationId:res.locals.cid}})
    await record(tx,a.id,'payment.requested',res.locals.cid,undefined,p.id)
    return {id:p.id,reference:p.reference}
  })
  res.status(202).json(result)
})

const errors:ErrorRequestHandler = (error,req,res,next) => {
  if (res.headersSent) return next(error)
  if (error instanceof Problem) return res.status(error.code).json({error:error.message})
  if (error instanceof z.ZodError) return res.status(400).json({error:error.issues.map(i=>i.path.join('.')+' '+i.message).join(', ')})
  if (error.code==='P2002') return res.status(409).json({error:'Account or application already exists'})
  if (error.code==='P2025') return res.status(404).json({error:'Record not found'})
  if (error.status===413) return res.status(413).json({error:'Maximum file size is 1 MiB'})
  if (error.status===400) return res.status(400).json({error:'Invalid request'})
  res.locals.log.error({type:error.name},'Portal operation failed')
  res.status(503).json({error:'Service temporarily unavailable'})
}
api.use(errors)
app.use(api)
