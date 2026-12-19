import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHmac,randomUUID} from 'node:crypto'
import {request} from 'node:http'
import {setTimeout as sleep} from 'node:timers/promises'
import scans from '../services/evaluation-service/dist/scan.js'
export const {db,storage,bucket,generate,hash}=scans
export const base='http://evaluation-service:4003'
export async function wait(fn,timeout=90000){
  const end=Date.now()+timeout
  do{
    const value=await fn()
    if(value)return value
    await sleep(250)
  }while(Date.now()<end)
  throw Error('Timed out waiting for scan progress')
}
export async function reviewerHeaders(){
  const password=createHmac('sha256',readFileSync('/app/runtime/key')).update('local-reviewer').digest('hex').slice(0,24)
  const login=await fetch('http://application-service:4001/login',{method:'POST',
    headers:{'x-portal':'1','content-type':'application/json'},body:JSON.stringify({email:'reviewer@example.test',password})})
  assert.equal(login.status,200)
  const headers={cookie:login.headers.get('set-cookie').split(';')[0],'x-portal':'1','content-type':'application/json'}
  return headers
}
export async function plan(count,merit=false,linkDemo=false){
  const headers=await reviewerHeaders()
  const examApi='http://exam-service:4002/admin/'
  const post=async(url,body,status)=>{
    const r=await fetch(url,{method:'POST',headers,body:JSON.stringify(body)})
    assert.equal(r.status,status,url+' '+r.status)
    return r.json()
  }
  const {exam,run}=await post(examApi+'scan-fixtures',{count,merit,linkDemo},202)
  await wait(async()=>{
    const r=await fetch(examApi+exam+'/runs/'+run,{headers})
    assert.equal(r.status,200)
    const a=await r.json()
    assert.ok(!['FAILED','INCOMPLETE'].includes(a.state))
    return a.state==='COMPLETED'
  })
  const p=await post(base+'/review/plan',{exam,run,count},200)
  return {manifest:p.manifest,images:p.images.map(x=>Buffer.from(x,'base64'))}
}
export function hub(n,p){
  const name='hub-'+n
  const headers={authorization:'Bearer '+readFileSync('/app/scan-hubs/'+name,'utf8'),'x-correlation-id':p.manifest.id}
  const url=base+'/hubs/'+name+'/batches/'+p.manifest.id
  const path=i=>url+'/'+p.manifest.sheets[i].candidate
  async function send(endpoint,method,body,status){
    const r=await fetch(endpoint,{method,headers:{...headers,'content-type':Buffer.isBuffer(body)?'image/png':'application/json'},
      body,signal:AbortSignal.timeout(20000)})
    const text=await r.text()
    assert.equal(r.status,status,method+' '+r.status+' '+text.slice(0,120))
    return JSON.parse(text)
  }
  const start=(m=p.manifest,status=200)=>send(url,'POST',JSON.stringify(m),status)
  const progress=()=>send(url,'GET',undefined,200)
  const put=(i,data=p.images[i],status=200)=>send(path(i),'PUT',data,status)
  async function interrupt(i){
    // Break a real HTTP stream before the declared content length is satisfied.
    const data=p.images[i]
    await new Promise((resolve,reject)=>{
      const req=request(path(i),{method:'PUT',headers:{...headers,'content-type':'image/png','content-length':data.length}})
      let flushed=false
      req.on('error',err=>{if(!flushed)reject(err)})
      req.on('close',()=>flushed?resolve():reject(Error('No partial write')))
      req.write(data.subarray(0,Math.floor(data.length/2)),()=>{flushed=true;req.destroy()})
    })
  }
  async function upload({stopAt,repeat=1,replay=false}={}){
    const results=[]
    for(let r=0;r<repeat;r++){
      const opened=await start()
      const seen=new Set((await progress()).received)
      let sent=0
      for(let i=0;i<p.images.length;i++){
        if(!replay&&seen.has(p.manifest.sheets[i].candidate))continue
        if(i===stopAt){await interrupt(i);break}
        const reply=await put(i)
        if(replay)assert.equal(reply.action,'DUPLICATE')
        sent++
      }
      results.push({action:opened.action,sent})
    }
    return results
  }
  return {start,put,progress,upload,url}
}
export function change(p,i,image){
  const manifest=structuredClone(p.manifest),images=p.images.slice()
  manifest.id=randomUUID()
  images[i]=image
  manifest.sheets[i].digest=hash(image)
  return {manifest,images}
}
