import {createHash,createHmac} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import { Client } from 'minio'
import {z} from 'zod'
import {log,once,completedQueue,PermanentFailure,type Event} from '@parikshahub/shared'
import type {CardJob} from '../generated/client'
import {db,demo,type Tx} from './db'
import {render} from './pdf'

export const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
export const bucket='admit-cards'
export const storage=(role:'card-write'|'card-read')=>new Client({endPoint:'minio',port:9000,useSSL:false,
  region:'us-east-1',accessKey:role,secretKey:readFileSync('/app/'+role+'/key','utf8')})
export const origin=()=>z.string().url().parse(process.env.CARD_ORIGIN??'http://127.0.0.1:5173').replace(/\/$/,'')
export const url=(host:string,token:string)=>host+'/#verify/'+token
export async function startCampaign(tx:Tx,run:string,synthetic=false){
  const r=await tx.allocationRun.findUnique({where:{id:run},include:{owner:true}})
  if(!r||r.state!=='COMPLETED'||!r.total||r.total!==r.allocated||r.owner.active!==r.id)return
  if(synthetic?!r.exam.startsWith('synthetic-'):r.exam!==demo)return
  await tx.cardCampaign.updateMany({where:{allocation:{exam:r.exam},run:{not:r.id},state:{not:'INVALIDATED'}},
    data:{state:'INVALIDATED'}})
  await tx.cardCampaign.upsert({where:{run},update:{},create:{run,synthetic,expected:r.total,
    origin:origin(),correlation:r.correlation}})
}
export async function completion(event:Event){
  if(event.producer!=='exam-service'||event.eventType!=='exam.allocation.completed'||
    !z.string().uuid().safeParse(event.payload.run).success)throw new PermanentFailure('Invalid completion')
  await db.$transaction(tx=>once(tx,completedQueue.queue,event,async t=>{
    if(event.payload.exam!==demo)return
    await t.$queryRaw`SELECT id FROM "Examination" WHERE id=${demo} FOR UPDATE`
    await startCampaign(t,event.payload.run as string)
  }))
}
export async function reconcileDemo(){
  await db.$transaction(async tx=>{
    const [exam]=await tx.$queryRaw<{active:string|null}[]>`SELECT active FROM "Examination" WHERE id=${demo} FOR UPDATE`
    if(exam?.active)await startCampaign(tx,exam.active)
  })
}

// Serialize cursor changes on the campaign, never on the worker's network operations.
export async function enumerate(run:string,batch:number){
  if(!Number.isInteger(batch)||batch<1||batch>250)throw Error('Invalid batch')
  return db.$transaction(async tx=>{
    const [row]=await tx.$queryRaw<{cursor:string|null,queued:number,expected:number,attempt:number,synthetic:boolean}[]>`
      SELECT c.cursor,c.queued,c.expected,a.attempt,c.synthetic FROM "CardCampaign" c
      JOIN "AllocationRun" a ON a.id=c.run JOIN "Examination" e ON e.active=c.run
      WHERE c.run=${run}::uuid AND c.state='GENERATING' AND c.queued<c.expected FOR UPDATE OF c`
    if(!row)return false
    if(!row.synthetic&&batch>16)throw Error('Source limit')
    const groups=await tx.$queryRaw<{first:string,last:string,n:number}[]>`
      WITH page AS (SELECT candidate FROM "Decision"
        WHERE run=${run}::uuid AND attempt=${row.attempt} AND candidate>${row.cursor??'00000000-0000-0000-0000-000000000000'}::uuid
        AND seat IS NOT NULL AND snapshot->>8 IN ('PAID','WAIVED')
        ORDER BY candidate LIMIT ${batch*40}),
      numbered AS (SELECT candidate,(row_number() OVER(ORDER BY candidate)-1)/${batch} AS i FROM page)
      SELECT min(candidate::text) AS first,max(candidate::text) AS last,count(*)::int AS n
      FROM numbered GROUP BY i ORDER BY i`
    if(!groups.length)throw Error('Decision count does not match allocation')
    let queued=row.queued
    const jobs=groups.map(g=>{
      const part=queued
      queued+=g.n
      return {run,part,size:g.n,first:g.first,last:g.last}
    })
    await tx.cardJob.createMany({data:jobs})
    await tx.cardCampaign.update({where:{run},data:{queued,cursor:groups.at(-1)!.last}})
    return queued<row.expected
  },{timeout:30000})
}
export async function claim(run:string,limit=2147483647,urgent=false){
  const [job]=await db.$queryRaw<CardJob[]>`
    UPDATE "CardJob" j SET state='PROCESSING',fence=gen_random_uuid(),attempts=attempts+1,
      due=now()+interval '30 seconds' FROM (
      SELECT b.run,b.part FROM "CardJob" b JOIN "CardCampaign" c ON c.run=b.run
      JOIN "Examination" e ON e.active=b.run
      WHERE b.run=${run}::uuid AND c.state='GENERATING' AND b.part<${limit}
        AND (CASE WHEN ${urgent} THEN b.state='URGENT' ELSE b.state IN ('PROCESSING','QUEUED') END) AND b.due<=now()
      ORDER BY b.part LIMIT 1 FOR UPDATE OF b SKIP LOCKED) pick
    WHERE j.run=pick.run AND j.part=pick.part RETURNING j.*`
  return job
}

type Assignment={candidate:string,application:string,slot:number,seat:number,district:number,
  ground:boolean,scribe:boolean,version:number}
const source=z.object({candidate:z.string().uuid(),application:z.string().uuid(),version:z.number().int(),
  name:z.string().min(1),photo:z.string(),photoHash:z.string()})
const fixture=readFileSync(join(__dirname,'../synthetic.jpg'))
const fixtureHash=sha(fixture)
async function identities(rows:Assignment[]){
  const res=await fetch('http://application-service:4001/internal/card-sources',{
    method:'POST',headers:{authorization:'Bearer '+readFileSync('/app/card-auth/key','utf8'),'content-type':'application/json'},
    body:JSON.stringify(rows.map(x=>x.application)),signal:AbortSignal.timeout(12000)})
  if(!res.ok)throw Error('Card source HTTP '+res.status)
  const sources=z.array(source).parse(await res.json())
  return new Map(sources.map(x=>[x.application,x]))
}
type CardMeta={candidate:string,token:string,photoHash:string,start:number,bytes:number,digest:string}
export async function makePack(job:CardJob){
  const c=await db.cardCampaign.findUniqueOrThrow({where:{run:job.run},include:{allocation:true}})
  const a=c.allocation
  const rows=await db.$queryRaw<Assignment[]>`SELECT d.candidate,d.application,d.slot,d.seat,i.district,
    (snapshot->>5)::boolean ground,(snapshot->>6)::boolean scribe,(snapshot->>7)::int version
    FROM "Decision" d JOIN "Inventory" i ON i.run=d.run AND i.slot=d.slot
    WHERE d.run=${job.run}::uuid AND d.attempt=${a.attempt}
      AND d.candidate BETWEEN ${job.first}::uuid AND ${job.last}::uuid
      AND snapshot->>8 IN ('PAID','WAIVED') ORDER BY d.candidate`
  if(rows.length!==job.size)throw Error('Invalid allocation range')
  const inputs=c.synthetic?null:await identities(rows)
  const salt=readFileSync('/app/card-auth/key')
  const cards:CardMeta[]=[],parts:Buffer[]=[]
  let start=0
  for(const r of rows){
    const info=inputs?.get(r.application)
    if(!c.synthetic&&(!info||info.candidate!==r.candidate||info.version!==r.version))
      throw Error('Candidate snapshot mismatch')
    const photo=info?Buffer.from(info.photo,'base64'):fixture
    const photoHash=info?info.photoHash:fixtureHash
    if(info&&sha(photo)!==photoHash)throw Error('Corrupt photo')
    const token=createHmac('sha256',salt).update('qr:'+job.run+':'+r.candidate).digest('base64url').slice(0,24)
    const pdf=await render({...r,name:info?.name??'Synthetic '+r.candidate.slice(0,12),photo,
      version:a.version,url:url(c.origin,token)})
    parts.push(pdf)
    cards.push({candidate:r.candidate,token,photoHash,start,bytes:pdf.length,digest:sha(pdf)})
    start+=pdf.length
  }
  const data=Buffer.concat(parts)
  const digest=sha(data)
  return {cards,data,digest,object:'v1/'+job.run+'/'+job.part+'-'+digest+'.pack'}
}
export type Pack=Awaited<ReturnType<typeof makePack>>
export async function upload(client:Client,pack:Pack){
  await client.putObject(bucket,pack.object,pack.data,pack.data.length,{'Content-Type':'application/octet-stream'})
}
export async function finish(job:CardJob,p:Pack){
  await db.$transaction(async tx=>{
    const n=await tx.$executeRaw`UPDATE "CardJob" SET state='READY',done=now(),bytes=${p.data.length},
      digest=${p.digest},object=${p.object},error=NULL WHERE run=${job.run}::uuid AND part=${job.part}
      AND fence=${job.fence}::uuid AND state='PROCESSING' AND due>now()`
    if(n!==1)throw Error('Lease lost')
    await tx.$executeRaw`INSERT INTO "AdmitCard"(run,part,candidate,token,"photoHash",start,bytes,digest)
      SELECT ${job.run}::uuid,${job.part},x.* FROM jsonb_to_recordset(${JSON.stringify(p.cards)}::jsonb)
      AS x(candidate uuid,token text,"photoHash" text,start int,bytes int,digest text)`
    const count=await tx.$executeRaw`UPDATE "CardCampaign" c SET ready=ready+${job.size},
      state=CASE WHEN ready+${job.size}=expected THEN 'READY' WHEN ready+failed+${job.size}=expected THEN 'FAILED' ELSE state END,
      finished=CASE WHEN ready+failed+${job.size}=expected THEN now() END
      WHERE run=${job.run}::uuid AND state='GENERATING' AND EXISTS(SELECT FROM "Examination" e WHERE e.active=c.run)`
    if(!count)throw Error('Campaign replaced')
  },{timeout:15000})
}
export async function retry(job:CardJob,reason:string){
  const dead=job.attempts>=4
  await db.$transaction(async tx=>{
    const updated=await tx.cardJob.updateMany({where:{run:job.run,part:job.part,fence:job.fence,state:'PROCESSING'},
      data:{state:dead?'FAILED':'QUEUED',error:reason,due:new Date(Date.now()+Math.min(30000,1000*2**job.attempts))}})
    if(!updated.count)return
    await tx.cardFailure.create({data:{run:job.run,part:job.part,attempt:job.attempts,reason}})
    if(dead)await tx.$executeRaw`UPDATE "CardCampaign" SET failed=failed+${job.size},
      state=CASE WHEN ready+failed+${job.size}=expected THEN 'FAILED' ELSE state END
      WHERE run=${job.run}::uuid AND state='GENERATING'`
  })
}
export async function processJob(client:Client,job:CardJob,correlationId:string,
  afterUpload?:(pack:Pack)=>Promise<void>){
  const fields={run:job.run,part:job.part,attempt:job.attempts,correlationId}
  try{
    if(job.attempts>4)throw Error('Lease retry limit')
    const pack=await makePack(job)
    await upload(client,pack)
    if(afterUpload)await afterUpload(pack)
    await finish(job,pack)
    log.info({...fields,count:job.size},'Cards ready')
  }catch(error){
    const reason=error instanceof Error&&/^(Lease|Unsupported|Invalid allocation|Candidate snapshot|Card source|Corrupt photo|Campaign replaced)/.test(error.message)
      ?error.message.slice(0,96):'Generation or storage failure'
    log.warn({...fields,reason},'Card batch failed')
    await retry(job,reason)
  }
}
