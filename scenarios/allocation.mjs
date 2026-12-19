import { randomUUID,createHmac } from 'node:crypto'
import {readFileSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import service from '../services/exam-service/dist/db.js'
export const {db,seed}=service
export function session(){
  let cookie=''
  return async (path,body,method=body?'POST':'GET',status=200,owner='exam')=>{
    const binary=Buffer.isBuffer(body)
    const response=await fetch('http://'+owner+'-service:'+(owner==='exam'?4002:4001)+'/'+path,{
      method,headers:{cookie,'x-portal':'1',...(body?{'content-type':binary?'image/png':'application/json'}:{})},
      body:binary?body:JSON.stringify(body),signal:AbortSignal.timeout(30000)})
    const set=response.headers.get('set-cookie')
    if(set)cookie=set.split(';')[0]
    if(response.status!==status)throw Error(path+' HTTP '+response.status)
    return response.headers.get('content-type')?.includes('application/json')?response.json():null
  }
}
export async function reviewer(){
  const api=session()
  const password=createHmac('sha256',readFileSync('/app/runtime/key')).update('local-reviewer').digest('hex').slice(0,24)
  await api('login',{email:'reviewer@example.test',password},'POST',200,'application')
  return api
}
export async function wait(fn,timeout=60000,interval=500){
  const end=Date.now()+timeout
  while(Date.now()<end){
    const v=await fn()
    if(v)return v
    await sleep(interval)
  }
  throw Error('Timed out waiting for durable result')
}
export async function finish(api,exam,id){
  let last=''
  return wait(async()=>{
    const r=await api('admin/'+exam+'/runs/'+id)
    if(last!==r.state){console.log('version',r.version,r.state);last=r.state}
    if(r.state==='FAILED')throw Error(r.error)
    return ['INCOMPLETE','COMPLETED'].includes(r.state)&&r
  },1200000,1500)
}
// Isolated bulk import of complete projection facts. It does not create payment traffic.
export async function fixture(count){
  const exam='synthetic-'+randomUUID()
  await seed(exam)
  for(let start=0;start<count;start+=30000){
    await db.$transaction(async tx=>{
      await tx.$executeRaw`INSERT INTO "Eligible"
        (exam,application,candidate,submitted,qualified,version,stage,preferences,ground,scribe)
        SELECT ${exam},md5('app-'||i)::uuid,md5('candidate-'||i)::uuid,
          '2026-01-01'::timestamptz+(i/4)*interval '1 millisecond',
          '2026-02-01'::timestamptz,4,CASE WHEN i%5=0 THEN 'WAIVED' ELSE 'PAID' END,
          ARRAY[d+1,(d+1)%30+1,(d+2)%30+1],i%13=0 OR i%41=0,i%41=0
        FROM (SELECT i,CASE WHEN i<=30000 THEN 0 ELSE i%30 END d
          FROM generate_series(${start+1}::int,${Math.min(start+30000,count)}::int) i) src`
      await tx.examination.update({where:{id:exam},data:{revision:{increment:1}}})
    },{timeout:60000})
  }
  return exam
}
