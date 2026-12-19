import {useEffect,useState} from 'react'

type Fixture={exam:string;run:string;id:string}
type Plan={manifest:Fixture&{sheets:{candidate:string;shift:number;digest:string}[]};images:string[]}
type Status={total:number;accepted:number;completed:string|null;received:string[];failed:number;
  ready:number;review:number;duplicates:number;conflicts:number;resumes:number;rejected:number}
const review='/api/evaluation/review/'
const key='scan-demo-v1'
function endpoint(f:Fixture,hub=1){return review+'hubs/hub-'+hub+'/batches/'+f.id}
export async function request<T>(url:string,body?:unknown,expected=0):Promise<T>{
  const image=body instanceof Uint8Array
  const response=await fetch(url,{method:image?'PUT':body?'POST':'GET',headers:{'X-Portal':'1',
    'Content-Type':image?'image/png':'application/json'},body:image?new Blob([Uint8Array.from(body)]):JSON.stringify(body)})
  if(expected&&response.status!==expected)throw Error('Conflict check did not return the expected status.')
  if(!expected&&!response.ok)throw Error('Request failed ('+response.status+'). Check the current batch before retrying.')
  return response.json()
}
const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))

export function ScanPanel(){
  const [fixture,setFixture]=useState<Fixture|undefined>(()=>JSON.parse(localStorage.getItem(key)??'null'))
  const [status,setStatus]=useState<Status>()
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const [offline,setOffline]=useState(false)
  useEffect(()=>{
    if(!fixture)return
    let active=true
    async function poll(f:Fixture){
      try{
        const data=await request<Status>(endpoint(f))
        if(active){setStatus(data);setOffline(false)}
      }catch{if(active)setOffline(true)}
    }
    void poll(fixture)
    const timer=setInterval(()=>void poll(fixture),3000)
    return ()=>{active=false;clearInterval(timer)}
  },[fixture])
  async function simulate(mode:'start'|'resume'|'repeat'|'conflict'){
    setBusy(true)
    setMessage('Preparing synthetic scans…')
    try{
      const count=10
      let f=fixture
      if(mode==='start'){
        const ref=await request<{exam:string;run:string}>('/api/exam/admin/scan-fixtures',{count})
        f={...ref,id:crypto.randomUUID()}
        for(let i=0;i<60;i++){
          const job=await request<{state:string}>('/api/exam/admin/'+f.exam+'/runs/'+f.run)
          if(job.state==='COMPLETED')break
          if(i===59||['INCOMPLETE','FAILED'].includes(job.state))throw Error('Synthetic allocation unavailable.')
          await delay(1000)
        }
      }
      if(!f)return
      const {manifest,images}=await request<Plan>(review+'plan',{exam:f.exam,run:f.run,count})
      manifest.id=f.id
      const url=endpoint(f,mode==='repeat'||mode==='conflict'?2:1)
      if(mode==='conflict'){
        manifest.sheets[0]!.digest='0'.repeat(64)
        await request(url,manifest,409)
        setMessage('Changed manifest rejected. Existing sheets preserved.')
      }else{
        for(let round=0;round<(mode==='repeat'?2:1);round++){
          await request(url,manifest)
          if(mode==='start'){
            localStorage.setItem(key,JSON.stringify(f))
            setFixture(f)
          }
          const current=await request<Status>(url)
          setStatus(current)
          for(const [i,row] of manifest.sheets.entries()){
            if(mode==='start'&&i===count/2)break
            if(mode!=='repeat'&&current.received.includes(row.candidate))continue
            await request(url+'/'+row.candidate,Uint8Array.from(atob(images[i]!),c=>c.charCodeAt(0)))
          }
        }
        setMessage(mode==='repeat'?'Hub 2 replayed the batch twice.':mode==='start'?'Interrupted halfway. Resume from saved progress.':'Resumed from saved progress.')
      }
      setStatus(await request<Status>(url))
    }catch(e){setMessage((e as Error).message)}
    finally{setBusy(false)}
  }
  return <article>
    <small>Reviewer · Synthetic scanning hubs</small><h2>Answer sheet uploads</h2>
    {fixture&&<code>{fixture.id}</code>}
    {offline&&<p role="alert">Batch status unavailable. Retrying…</p>}
    {status&&<>
      <h3>{status.completed?'Upload complete':busy?'Uploading':'Interrupted'} · {status.accepted} / {status.total} accepted</h3>
      <progress value={status.accepted} max={status.total} aria-label="Accepted sheets"/>
      <p>{status.ready} readable · {status.review} need review · {status.failed} failed · {status.rejected} rejected</p>
      <p>{status.resumes} resumes · {status.duplicates} duplicate submissions · {status.conflicts} conflicts</p>
    </>}
    <div style={{display:'flex',gap:10,flexWrap:'wrap'}}>
      <button disabled={busy} onClick={()=>simulate('start')}>Start demo and interrupt</button>
      {fixture&&!status?.completed&&<button disabled={busy} onClick={()=>simulate('resume')}>Resume hub 1</button>}
      {status?.completed&&<>
        <button disabled={busy} onClick={()=>simulate('repeat')}>Replay twice from hub 2</button>
        <button className="light" disabled={busy} onClick={()=>simulate('conflict')}>Test conflict</button>
      </>}
    </div><p role="status">{message}</p>
  </article>
}
