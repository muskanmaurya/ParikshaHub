import {Release} from './Results'
import {useEffect,useState} from 'react'
import {request} from './ScanPanel'

type Summary={version:number;id:string;state:string;total:number;done:number;error?:string}
type Stats={n:number;mean:string;sd:string}
type Preview=Summary&{final:boolean;stats:{overall:Stats;shifts:Stats[]};merit:{candidate:string;cents:number;rank:number;ticket:string}[];
  scores:{candidate:string;quarters:number;incorrect:number;shift:number}[];keys:{choices:string[]}[];reason:string}
type Change={reason:string;rawDelta:number;normalizedDelta:number;normalizationDelta:number;method:string;
  changes:{question:number;before:string;after:string;response:string;delta:number}[]}
const api='/api/evaluation/'
const key='score-demo-v1'
const pause=()=>new Promise(resolve=>setTimeout(resolve,1000))
function standard(){
  return Array.from({length:3},(_,i)=>Array.from({length:150},(_,q)=>q===9?'AC':'ABCD'[(q+i)%4]!))
}
export function ScorePanel(){
  const [ref,setRef]=useState<{exam:string;run:string}|null>(()=>JSON.parse(localStorage.getItem(key)??'null'))
  const [latest,setLatest]=useState<Summary>()
  const [preview,setPreview]=useState<Preview>()
  const [prior,setPrior]=useState<Preview>()
  const [reason,setReason]=useState('')
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const path=api+'review/marks/'+ref?.exam
  async function prepare(){
    setBusy(true)
    try{
      const count=60
      const f=await request<{exam:string;run:string}>('/api/exam/admin/scan-fixtures',{count,merit:true,linkDemo:true})
      for(let i=0;i<90;i++){
        const s=await request<Summary>('/api/exam/admin/'+f.exam+'/runs/'+f.run)
        if(s.state==='COMPLETED')break
        if(i===89||['FAILED','INCOMPLETE'].includes(s.state))throw Error('Allocation unavailable')
        await pause()
      }
      const plan=await request<{manifest:{id:string;sheets:{candidate:string}[]};images:string[]}>(api+'review/plan',{...f,count})
      const url=api+'review/hubs/hub-1/batches/'+plan.manifest.id
      await request(url,plan.manifest)
      for(const [i,r] of plan.manifest.sheets.entries()){
        await request(url+'/'+r.candidate,Uint8Array.from(atob(plan.images[i]!),c=>c.charCodeAt(0)))
        setMessage('Uploaded '+(i+1)+' / 60')
      }
      localStorage.setItem(key,JSON.stringify(f))
      setLatest(undefined);setPreview(undefined);setPrior(undefined);setRef(f);setMessage('Ready for initial keys.')
    }catch(e){setMessage((e as Error).message)}finally{setBusy(false)}
  }
  useEffect(()=>{
    if(!ref)return
    let live=true,timer:number
    async function poll(){
      try{
        const data=await request<{latest:Summary;active:Summary}>(path)
        if(!live)return
        setLatest(data.latest)
        if(data.active&&data.active.id!==preview?.id){
          const value=await request<Preview>(path+'/'+data.active.id)
          if(live){setPreview(value);setPrior(preview)}
        }
      }catch{if(live)setMessage('Calculation status unavailable.')}
      if(live)timer=window.setTimeout(poll,2500)
    }
    void poll()
    return ()=>{live=false;clearTimeout(timer)}
  },[path,preview])
  async function submit(){
    setBusy(true)
    try{
      if(latest&&['FAILED','BLOCKED'].includes(latest.state)){
        const r=await fetch(path+'/'+latest.id+'/retry',{method:'POST',headers:{'x-portal':'1'}})
        if(!r.ok)throw Error('Retry unavailable')
      }else{
        const keys=standard()
        if(preview)keys[0]!.splice(0,4,'B','C','D','-')
        await request(path,{run:ref!.run,base:latest?.version??0,keys,request:crypto.randomUUID(),
          final:!!preview,reason:preview?reason:'Initial three demonstration papers'})
      }
      setMessage('Campaign requested.')
    }catch(e){setMessage((e as Error).message)}finally{setBusy(false)}
  }
  const retry=latest&&['FAILED','BLOCKED'].includes(latest.state)
  return <article><small>Reviewer · Private preview</small><h2>Scoring and merit</h2>
    <button disabled={busy} onClick={prepare}>Prepare 60 synthetic sheets</button>
    {ref&&<section className="placement">
      {latest&&<p>Version {latest.version} · {latest.state} · {latest.done} / {latest.total} scored {latest.error}</p>}
      {preview?.version===1&&<label>Shift 1 · Change Q1–3 to B, C, D and drop Q4
        <input placeholder="Revision reason" value={reason} onChange={e=>setReason(e.target.value)}/></label>}
      {(!latest||retry||preview?.version===1&&latest.state==='COMPLETE'&&latest.version===1)&&
        <button disabled={busy||!!preview&&!retry&&!reason.trim()} onClick={submit}>
          {retry?'Retry calculation':preview?'Revise key and recalculate':'Create initial keys and score'}</button>}
    </section>}
    <p role="status">{message}</p>
    {preview&&<>
      {preview.final&&ref&&<Release key={preview.id} exam={ref.exam} id={preview.id}/>}
      <h3>Version {preview.version} · {preview.reason}</h3>
      {[preview.stats.overall,...preview.stats.shifts].map((s,i)=><p key={i}>{i?'Shift '+i:'Overall'} · {s.n} sheets · mean {Number(s.mean).toFixed(3)} · SD {Number(s.sd).toFixed(3)}</p>)}
      <div className="capacity"><table><thead><tr><th>Rank</th><th>Candidate</th><th>Shift</th><th>Wrong</th><th>Raw</th><th>Normalized</th><th>Comparison</th></tr></thead>
        <tbody>{preview.merit.map(m=>{
          const r=preview.scores.find(s=>s.candidate===m.candidate)!
          const old=prior?.merit.find(s=>s.candidate===m.candidate)
          return <tr key={m.candidate}><td>{m.rank}</td><td>{m.candidate.slice(-6)}</td><td>{r.shift}</td><td>{r.incorrect}</td>
            <td>{r.quarters/4}</td><td>{(m.cents/100).toFixed(2)}</td><td>{preview.version>1&&
              <a target="_blank" rel="noreferrer" href={'/#explain/'+preview.id+'/'+m.candidate+'/'+m.ticket}>{old?'From '+(old.cents/100).toFixed(2):'Explain change'}</a>}</td></tr>
        })}</tbody></table></div>
    </>}
  </article>
}
export function Explanation(){
  const [data,setData]=useState<Change>()
  const [error,setError]=useState(false)
  useEffect(()=>{
    const [,id,candidate,ticket]=location.hash.split('/')
    fetch(api+'explanation/'+id+'/'+candidate,{headers:{'x-demo-ticket':ticket??''},cache:'no-store'})
      .then(r=>{if(!r.ok)throw Error();return r.json()}).then(setData).catch(()=>setError(true))
  },[])
  return <main><article><small>ParikshaHub · Individual explanation</small><h2>Why your marks changed</h2>
    {data?<><p>{data.reason}</p>
      {data.changes.map(c=><p key={c.question}>Q{c.question} · {c.before} → {c.after==='-'?'Dropped':c.after} · Your choice {c.response||'blank'} · Change {c.delta}</p>)}
      <p>Raw change {data.rawDelta} · Normalization effect {data.normalizationDelta} · Total change {data.normalizedDelta}</p>
      <p>{data.method}</p></>:error?'Explanation unavailable':'Loading…'}</article></main>
}
