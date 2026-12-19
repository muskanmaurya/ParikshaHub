import {useEffect,useState} from 'react'
import {request} from './ScanPanel'
const base='/api/publication/'
type Edition={id:string;version:number;total:number;releaseAt?:string;state:string}
type Result={exam:string;version:number;rank:number;cents:number;releaseAt:string;explanation:{
  reason:string;rawDelta?:number;normalizedDelta?:number;normalizationDelta?:number;
  changes?:{question:number;before:string;after:string;response:string;delta:number}[]}}
function useFeed<T>(path:string){
  const [data,set]=useState<T[]>([])
  const [error,fail]=useState(false)
  useEffect(()=>{
    let active=true,timer:number
    async function poll(){
      try{
        const rows=await request<T[]>(base+path)
        if(active){set(rows);fail(false)}
      }catch{if(active)fail(true)}
      if(active)timer=window.setTimeout(poll,5000)
    }
    void poll()
    return ()=>{active=false;clearTimeout(timer)}
  },[path])
  return {data,error}
}
export function Release({exam,id}:{exam:string;id:string}){
  const {data,error}=useFeed<Edition>('admin/'+exam)
  const row=data.find(r=>r.id===id)
  const [when,set]=useState('')
  const [message,say]=useState('')
  async function schedule(){
    try{
      const r=await fetch(base+'admin/'+id+'/schedule',{method:'POST',headers:{'X-Portal':'1','Content-Type':'application/json'},
        body:JSON.stringify({releaseAt:new Date(when).toISOString()})})
      say(r.ok?'Release scheduled.':'Choose a future minute for the latest complete final version.')
    }catch{say('Scheduling unavailable.')}
  }
  return <section className="placement"><h3>Release · Version {row?.version}</h3>
    {error?'Publication service unavailable':!row?'Preparing result snapshot…':row.releaseAt?
      <p>{row.state} · {new Date(row.releaseAt).toLocaleString()}</p>:<>
      <label>Release minute · local time (cannot be changed)
        <input type="datetime-local" value={when} onChange={e=>set(e.target.value)}/></label>
      <button disabled={!when} onClick={schedule}>Schedule {row.total} results</button>
      <p role="status">{message}</p></>}</section>
}
export function Results(){
  const {data,error}=useFeed<Result>('mine')
  return <article><h2>My results</h2>{error?'Results unavailable':!data.length?'No published results yet.':
    data.map(r=><section className="placement" key={r.exam}>
      <small>{r.exam} · Version {r.version} · {new Date(r.releaseAt).toLocaleString()}</small>
      <h3>Normalized marks {(r.cents/100).toFixed(2)} · Rank {r.rank}</h3>
      <p>{r.explanation.reason}</p>
      {r.explanation.changes&&<details><summary>Why my marks changed</summary>
        <p>Raw change {r.explanation.rawDelta} · Normalization effect {r.explanation.normalizationDelta} · Total change {r.explanation.normalizedDelta}</p>
        {r.explanation.changes.map(c=><p key={c.question}>Q{c.question} · {c.before} → {c.after==='-'?'Dropped':c.after} · Your answer {c.response||'blank'} · Change {c.delta}</p>)}
      </details>}
    </section>)}</article>
}
