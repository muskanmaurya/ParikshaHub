import { PDFDocument, PDFName } from 'pdf-lib'
import QRCode from 'qrcode'

export interface Ticket {
  name:string; application:string; photo:Buffer; slot:number; seat:number; district:number
  ground:boolean; scribe:boolean; version:number; url:string
}

// DeviceGray, 1 bit per module. Leave the surrounding card area unprinted as a quiet zone.
export function matrix(url:string) {
  const {modules}=QRCode.create([{data:Buffer.from(url),mode:'byte'}],{errorCorrectionLevel:'M',maskPattern:2})
  const size=modules.size, stride=Math.ceil(size/8)
  const bytes=Buffer.alloc(size*stride,255)
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    if(modules.data[y*size+x])bytes[y*stride+(x>>3)]! &= ~(128>>(x%8))
  }
  return {size,bytes}
}


let cache: {photo:Buffer,size:number,data:Buffer,content:number,qr:number,w:number,h:number}|undefined
export async function render(t:Ticket){
  const {size,bytes}=matrix(t.url)
  const template=cache?.size===size&&cache.photo.equals(t.photo)?cache:undefined
  const base=template??await prepare(t.photo)
  const {w,h}=base
  const navy='0.055 0.17 0.31', blue='0.1 0.32 0.6', muted='0.24 0.34 0.46'
  function text(x:number,y:number,value:string,pt=11,bold=false,color=navy){
    if(/[^\x20-\x7e\xa0-\xff]/.test(value))throw Error('Unsupported PDF font character')
    const safe=value.replace(/[()\\]/g,'\\$&')
    return `BT /${bold?'B':'R'} ${pt} Tf ${color} rg ${x} ${y} Td (${safe}) Tj ET\n`
  }
  const centre=Math.floor(t.slot/10), shift=t.slot%10
  const date=shift===3?'11 February 2030':'10 February 2030'
  const time=shift===2?'14:00 IST':'09:00 IST'
  const needs=[t.ground||t.scribe?'Ground-floor seat':'',t.scribe?'Scribe':''].filter(Boolean).join('  /  ')||'None requested'
  const info=(x:number,y:number,k:string,v:string)=>text(x,y,k,9,true,muted)+text(x,y-22,v,14,true)
  const lines=t.name.match(/.{1,34}/g)??[]
  const stream=[
    navy+' rg 0 729 595 113 re f', '0.09 0.68 0.63 rg 0 725 595 4 re f',
    text(40,801,'PARIKSHAHUB    /    FICTIONAL SAPTAGIRI BOARD',10,true,'0.76 0.88 1'),
    text(40,756,'Examination admit card',25,true,'1 1 1'),
    text(455,758,'VERSION  '+t.version,11,true,'1 1 1'),
    text(40,688,'STATE RECRUITMENT EXAMINATION',12,true,blue),
    text(40,650,'CANDIDATE',9,true,muted),
    ...lines.map((line,i)=>text(40,627-i*17,line,15,true)),
    text(40,570,'APPLICATION / ROLL NUMBER',9,true,muted),
    text(40,551,t.application,12),
    `q ${w} 0 0 ${h} ${497-w/2} ${610-h/2} cm /Portrait Do Q`,
    '0.93 0.96 0.99 rg 40 407 515 110 re f',
    info(57,482,'EXAMINATION DATE',date),info(249,482,'SHIFT',shift+'  /  '+time),
    info(446,482,'SEAT',String(t.seat)),text(57,427,'Local time: India   /   Synthetic examination schedule',10,false,muted),
    info(40,371,'EXAMINATION CENTRE','Saptagiri Test Centre '+centre),
    info(435,371,'DISTRICT',String(t.district)),
    text(40,325,centre+' Examination Road, District '+t.district+', Saptagiri (fictional)',12),
    info(40,285,'ACCESSIBILITY',needs),
    '0.79 0.85 0.91 RG 40 226 m 555 226 l S',
    text(40,183,'Online verification',16,true),
    text(40,158,'Scan the QR code to check the current card status.'),
    text(40,138,'A replaced or withdrawn version is no longer valid.'),
    text(40,96,'DEMO ONLY   /   NOT AN OFFICIAL DOCUMENT',10,true,blue),
    'q 116 0 0 116 420 83 cm /Verify Do Q',
    text(40,38,'ParikshaHub     /     Fictional assessment demonstration',9,false,muted)
  ].join('\n')
  // Fixed length, uncompressed streams preserve every xref and /Length offset.
  const content=Buffer.from(stream.padEnd(2800,' '),'latin1')
  if(template&&content.length===2800){
    const result=Buffer.from(template.data)
    content.copy(result,template.content)
    bytes.copy(result,template.qr)
    return result
  }
  const {ctx,page,face,pdf}='ctx' in base?base:await prepare(t.photo)
  const qr=ctx.register(ctx.stream(bytes,{Type:'XObject',Subtype:'Image',Width:size,Height:size,
    ColorSpace:'DeviceGray',BitsPerComponent:1,Interpolate:false}))
  const font=(BaseFont:string)=>ctx.obj({Type:'Font',Subtype:'Type1',BaseFont,Encoding:'WinAnsiEncoding'})
  page.node.set(PDFName.of('Resources'),ctx.obj({Font:{R:font('Helvetica'),B:font('Helvetica-Bold')},
    XObject:{Portrait:face.ref,Verify:qr}}))

  page.node.addContentStream(ctx.register(ctx.stream(content)))
  const data=Buffer.from(await pdf.save({useObjectStreams:false,objectsPerTick:Infinity}))
  const at=data.indexOf(content),qrAt=data.indexOf(bytes)
  if(at>=0&&qrAt>=0&&content.length===2800)
    cache={photo:t.photo,size,data,content:at,qr:qrAt,w,h}
  return data
}
async function prepare(photo:Buffer){
  const pdf=await PDFDocument.create({updateMetadata:false})
  const page=pdf.addPage([595,842]),ctx=pdf.context
  const face=await pdf.embedJpg(Uint8Array.from(photo))
  const fit=Math.min(106/face.width,125/face.height)
  return {pdf,page,ctx,face,w:face.width*fit,h:face.height*fit}
}
