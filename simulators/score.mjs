import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {base,plan,hub,wait,reviewerHeaders,db} from './scan.mjs'

export function keys(revised=false){
  const papers=[0,1,2].map(shift=>Array.from({length:150},(_,q)=>q===9?'AC':'ABCD'[(q+shift)%4]))
  if(revised)papers[0].splice(0,4,'B','C','D','-')
  return papers
}
export async function setup(){
  const p=await plan(60,true)
  const {exam,run,sheets}=p.manifest
  assert.deepEqual([1,2,3].map(i=>sheets.filter(s=>s.shift===i).length),[20,20,20])
  await hub(1,p).upload()
  await wait(async()=>await db.scoreInput.count({where:{original:{exam}}})===60)
  const headers=await reviewerHeaders()
  const root=base+'/review/marks/'+exam
  const api=async(path='',body,status=body?202:200)=>{
    const r=await fetch(root+path,{headers,method:body?'POST':'GET',body:JSON.stringify(body)})
    const text=await r.text()
    assert.equal(r.status,status,text.slice(0,100))
    return JSON.parse(text)
  }
  const command=(version)=>({base:version-1,run,request:randomUUID(),final:version>1,keys:keys(version>1),
    reason:version===1?'Initial key':'Expert correction Q1 to Q3, invalid Q4 dropped'})
  async function complete(id){
    await wait(async()=>{
      const {latest}=await api()
      assert.equal(latest.id,id)
      assert.ok(!['FAILED','BLOCKED'].includes(latest.state),latest.error)
      return latest.state==='COMPLETE'
    })
    return api('/'+id)
  }
  return {p,api,command,complete,exam,root}
}
