import {createHash,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {Client} from 'minio'
import sharp from 'sharp'
import {z} from 'zod'
import {enqueue,systemClock} from '@parikshahub/shared'
import {PrismaClient,type Prisma,type AnswerSheet} from '../generated/client'

export const db=new PrismaClient()
export const bucket='answer-sheets'
export const storage=new Client({endPoint:'minio',port:9000,useSSL:false,region:'us-east-1',
  accessKey:'scan-store',secretKey:readFileSync('/app/scan-store/key','utf8')})
export const hash=(data:Buffer|string)=>createHash('sha256').update(data).digest('hex')
export const uuid=z.string().uuid().transform(s=>s.toLowerCase())
const row=z.object({candidate:uuid,shift:z.number().int().min(1).max(3)}).strict()
export const identity=z.object({exam:z.string().regex(/^[a-z0-9-]{1,80}$/),run:uuid})
export const manifest=identity.extend({id:uuid,sheets:z.array(row.extend({
  digest:z.string().regex(/^[a-f0-9]{64}$/)
}).strict()).min(1).max(500)}).strict().refine(m=>new Set(m.sheets.map(s=>s.candidate)).size===m.sheets.length)
export type Manifest=z.infer<typeof manifest>
export class Rejected extends Error{
  constructor(public status:number,reason:string){super(reason)}
}
export async function roster(exam:string,run:string,take:number,ids?:string[]){
  const r=await fetch('http://exam-service:4002/internal/scan-roster',{
    headers:{authorization:'Bearer '+readFileSync('/app/scan-key/key','utf8'),'content-type':'application/json'},
    method:'POST',body:JSON.stringify({exam,run,take,ids}),signal:AbortSignal.timeout(6000)})
  if(r.status===409)throw new Rejected(409,'Inactive allocation')
  if(!r.ok)throw Error('Roster unavailable')
  return z.array(row).parse(await r.json())
}

export async function announce(tx:Prisma.TransactionClient,s:AnswerSheet,kind:'stored'|'ready'){
  const eventType='scan.sheet.'+kind
  await enqueue(tx,{eventType,eventId:randomUUID(),schemaVersion:1,producer:'evaluation-service',
    occurredAt:systemClock.now().toISOString(),aggregateId:s.id,aggregateVersion:kind==='stored'?1:2,
    correlationId:s.correlation,payload:{sheet:s.id,exam:s.exam,run:s.run,shift:s.shift}},eventType+'.v1')
}

// Synthetic paper: three columns of 50 rows, four 10px cells per row, zero marks means blank.
export async function generate(candidate:string,shift:number,unreadable=false){
  const pixels=Buffer.alloc(150*500,255)
  const seed=Buffer.from(hash(candidate+':'+shift),'hex')
  for(let q=0;q<150;q++){
    const mark=(seed[q%32]!+q)%5
    for(let k=0;k<4;k++){
      const x=50*Math.floor(q/50)+10*k+4,y=(q%50)*10+1
      for(let h=0;h<8;h++)for(let w=0;w<8;w++){
        const ink=unreadable&&q===0||k===mark
        pixels[(y+h)*150+x+w]=ink?0:h===0||w===0||w===7||h===7?160:255
      }
    }
  }
  return sharp(pixels,{raw:{width:150,height:500,channels:1}}).png().toBuffer()
}
export async function decode(data:Buffer){
  const png=sharp(data,{limitInputPixels:75000,failOn:'warning'})
  const meta=await png.metadata()
  if(meta.format!=='png'||meta.width!==150||meta.height!==500||meta.hasAlpha||meta.pages&&meta.pages!==1)
    throw Error('Unsupported format')
  return png.greyscale().raw().toBuffer()
}
export function recognize(pixels:Buffer){
  const answers:string[]=[]
  for(let q=0;q<150;q++){
    let value=''
    for(let k=0;k<4;k++){
      const x=50*Math.floor(q/50)+10*k+4,y=(q%50)*10+1
      if(pixels[y*150+x]!>200)return null
      const intensity=pixels[(y+4)*150+x+4]!
      if(intensity<60){
        if(value)return null
        value='ABCD'[k]!
      }else if(intensity<210)return null
    }
    answers.push(value)
  }
  return answers
}

type Stamp={batch:string,hub:string,correlation:string}
export async function register(m:Manifest,stamp:Stamp){
  const digest=hash(JSON.stringify(m))
  const prior=await db.scanBatch.findUnique({where:{id:m.id}})
  if(!prior){
    const assigned=await roster(m.exam,m.run,m.sheets.length,m.sheets.map(s=>s.candidate))
    const shifts=new Map(assigned.map(r=>[r.candidate,r.shift]))
    if(m.sheets.some(r=>shifts.get(r.candidate)!==r.shift))throw new Rejected(422,'Unknown candidate or wrong shift')
  }
  return db.$transaction(async tx=>{
    const created=await tx.scanBatch.createMany({data:[{id:m.id,exam:m.exam,run:m.run,hub:stamp.hub,
      manifest:m,digest,total:m.sheets.length}],skipDuplicates:true})
    const batch=await tx.scanBatch.findUniqueOrThrow({where:{id:m.id}})
    if(batch.digest!==digest)throw new Rejected(409,'Manifest conflict')
    const action=created.count?'OPEN':batch.completed?'REPLAY':'RESUME'
    await tx.scanAudit.create({data:{...stamp,action}})
    return {action,accepted:batch.accepted,total:batch.total}
  })
}
function matches(s:AnswerSheet,m:Manifest,entry:Manifest['sheets'][number]){
  if(s.digest!==entry.digest||s.shift!==entry.shift||s.run!==m.run)throw new Rejected(409,'Sheet conflict')
}
export async function accept(stamp:Stamp,candidate:string,data:Buffer){
  const batch=await db.scanBatch.findUniqueOrThrow({where:{id:stamp.batch}})
  const m=batch.manifest as Manifest
  const entry=m.sheets.find(s=>s.candidate===candidate)
  if(!entry)throw new Rejected(422,'Outside manifest')
  const digest=hash(data)
  if(entry.digest!==digest)throw new Rejected(422,'Checksum mismatch')
  const key={exam_candidate:{exam:m.exam,candidate}}
  const prior=await db.answerSheet.findUnique({where:key})
  if(prior)matches(prior,m,entry)
  const object='v1/'+m.run+'/'+candidate+'/'+digest+'.png'
  if(!prior){
    try{await decode(data)}catch{throw new Rejected(422,'Invalid PNG')}
    await storage.putObject(bucket,object,data,data.length,{'Content-Type':'image/png'})
  }
  return db.$transaction(async tx=>{
    const inserted=await tx.answerSheet.createMany({data:[{exam:m.exam,run:m.run,candidate,shift:entry.shift,
      object,digest,bytes:data.length,correlation:stamp.correlation}],skipDuplicates:true})
    const sheet=await tx.answerSheet.findUniqueOrThrow({where:key})
    matches(sheet,m,entry)
    if(inserted.count)await announce(tx,sheet,'stored')
    const receipt=await tx.scanReceipt.createMany({data:[{batch:m.id,hub:stamp.hub,sheet:sheet.id}],skipDuplicates:true})
    if(receipt.count)await tx.$executeRaw`UPDATE "ScanBatch" SET accepted=accepted+1,
      completed=CASE WHEN accepted+1=total THEN now() END WHERE id=${m.id}::uuid`
    const action=inserted.count?'ACCEPT':'DUPLICATE'
    await tx.scanAudit.create({data:{...stamp,candidate,sheet:sheet.id,action}})
    return {action,sheet:sheet.id}
  })
}
