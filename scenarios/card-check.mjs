import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {PDFDocument,PDFName} from 'pdf-lib'
import jsQR from 'jsqr'
import {db} from './allocation.mjs'
import cards from '../services/exam-service/dist/cards.js'
const {bucket,storage,url,sha}=cards
export async function decode(bytes){
  const pdf=await PDFDocument.load(bytes)
  assert.equal(pdf.getPageCount(),1)
  const images=pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject'))
  const image=images.lookup(PDFName.of('Verify'))
  const n=image.dict.lookup(PDFName.of('Width')).asNumber()
  const data=image.getContents()
  const w=(n+8)*6,pixels=new Uint8ClampedArray(w*w*4).fill(255)
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    if(data[y*Math.ceil(n/8)+(x>>3)]&(128>>(x%8)))continue
    for(let j=0;j<6;j++){
      const start=4*((6*(y+4)+j)*w+(x+4)*6)
      pixels.fill(0,start,start+24)
    }
  }
  const code=jsQR(pixels,w,w)
  assert.ok(code,'QR must decode')
  return {link:code.data,photo:Buffer.from(images.lookup(PDFName.of('Portrait')).getContents())}
}
export async function verify(run,count){
  const started=Date.now()
  const c=await db.cardCampaign.findUniqueOrThrow({where:{run},include:{allocation:true}})
  assert.equal(c.expected,count)
  assert.equal(c.ready,count)
  assert.equal(c.failed,0)
  assert.equal(c.state,'READY')
  const [summary]=await db.$queryRaw`SELECT count(*)::int AS total,count(DISTINCT d.candidate)::int AS candidates,
    count(a.token)::int AS matched FROM "Decision" d LEFT JOIN "AdmitCard" a ON a.run=d.run AND a.candidate=d.candidate AND a.invalidated IS NULL
    WHERE d.run=${run}::uuid AND d.attempt=${c.allocation.attempt} AND d.seat IS NOT NULL`
  assert.deepEqual(summary,{total:count,candidates:count,matched:count})
  assert.equal(await db.admitCard.count({where:{run}}),count)
  const jobs=await db.cardJob.findMany({where:{run},orderBy:{part:'asc'}})
  const reader=storage('card-read')
  const photo=readFileSync('services/exam-service/synthetic.jpg')
  let bytes=0,checked=0,samples=0
  await Promise.all(Array.from({length:4},async(_,i)=>{
    for(;i<jobs.length;i+=4){
      const j=jobs[i]
      assert.equal(j.state,'READY')
      const stream=await reader.getObject(bucket,j.object)
      const chunks=[]
      for await(const chunk of stream)chunks.push(chunk)
      const data=Buffer.concat(chunks)
      assert.equal(data.length,j.bytes)
      assert.equal(sha(data),j.digest)
      const rows=await db.admitCard.findMany({where:{run,candidate:{gte:j.first,lte:j.last}},orderBy:{start:'asc'}})
      assert.equal(rows.length,j.size)
      let cursor=0
      for(const r of rows){
        assert.equal(r.part,j.part)
        assert.equal(r.start,cursor)
        const pdf=data.subarray(cursor,cursor+=r.bytes)
        assert.equal(sha(pdf),r.digest)
        assert.ok(pdf.includes(photo)&&pdf.includes('/Portrait Do')&&pdf.includes('/Verify Do'))
        assert.equal(pdf.indexOf('%PDF-'),0)
        const end=/startxref\s+(\d+)\s+%%EOF\s*$/.exec(pdf.subarray(-64).toString())
        assert.ok(end&&pdf.indexOf('xref',+end[1])===+end[1])
        if(!r.start&&(i%300===0||i===jobs.length-1)){
          const {link}=await decode(pdf)
          assert.equal(link,url(c.origin,r.token))
          const response=await fetch('http://exam-service:4002/verify/'+r.token)
          assert.equal(response.status,200)
          assert.deepEqual(await response.json(),{valid:true})
          samples++
        }
        checked++
      }
      assert.equal(cursor,data.length)
      bytes+=cursor
    }
  }))
  assert.equal(checked,count)
  console.log({checked,missing:0,duplicates:0,objects:jobs.length,bytes,mean:bytes/count,samples,
    retries:jobs.reduce((sum,j)=>sum+j.attempts-1,0),failed:c.failed,verificationMs:Date.now()-started})
  if(count===900000)await (await import('./card-live.mjs')).downloadCheck()
}
