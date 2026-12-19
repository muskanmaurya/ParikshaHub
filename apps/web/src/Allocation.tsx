import {ScorePanel} from './ScorePanel'
import {ScanPanel} from './ScanPanel'
import {useState,useEffect} from 'react'

type Placement={state:string;centre?:number;district?:number;shift?:number;seat?:number;version?:number}
type Run={id:string;state:string;version:number;input:string|null;output:string|null;total:number;allocated:number;error?:string}
type Summary={eligible:number;capacity:number;active:Run|null;runs:Run[];
  centres:{code:number;district:number;capacity:number}[];usage:{code:number;used:number;capacity:number}[]}
const base='admin/board-demo'
async function read<T>(path:string,request?:string):Promise<T>{
  const response=await fetch('/api/exam/'+path,request?{method:'POST',headers:{'Content-Type':'application/json','X-Portal':'1'},body:JSON.stringify({request})}:{})
  if(!response.ok)throw Error(response.status===409?'An allocation is already running.':'Allocation data unavailable. Refresh or sign in again.')
  return response.json()
}
export function PlacementCard(){
  const [seat,setSeat]=useState<Placement>()
  const [error,setError]=useState(false)
  useEffect(()=>{
    let active=true
    const load=()=>read<Placement>('mine').then(value=>{if(active){setSeat(value);setError(false)}}).catch(()=>{if(active)setError(true)})
    void load()
    const timer=setInterval(load,8000)
    return ()=>{active=false;clearInterval(timer)}
  },[])
  return <section className="placement" aria-live="polite">
    <small>Examination centre</small>
    {error?<p role="alert">Unable to retrieve your allocation. Retrying…</p>:<>
      <h3>{seat?.state??'Checking allocation…'}</h3>
      {seat?.centre&&<p>Centre {seat.centre} · District {seat.district} · Day {seat.shift===3?2:1}, shift {seat.shift} · Seat {seat.seat} · Version {seat.version}</p>}
    </>}
    <CandidateCard/>
  </section>
}

export function AllocationDashboard(){
  const [data,setData]=useState<Summary>()
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(false)
  const [pending,setPending]=useState('')
  async function load(){
    try{setData(await read<Summary>(base));setError('')}
    catch(e){setError((e as Error).message)}
  }
  const current=data?.runs[0],previous=data?.runs[1]
  const running=current&&['QUEUED','READY','RUNNING'].includes(current.state)
  useEffect(()=>{void load()},[])
  useEffect(()=>{
    if(!running)return
    const timer=setInterval(load,2000)
    return ()=>clearInterval(timer)
  },[running])
  async function start(){
    setLoading(true)
    const request=pending||crypto.randomUUID()
    setPending(request)
    try{await read(base+'/runs',request);setPending('');await load()}
    catch(e){setError((e as Error).message)}
    finally{setLoading(false)}
  }
  const used=new Map(data?.usage.map(u=>[u.code,u]))
  const active=data?.active
  return <>
    <small>Reviewer · State recruitment examination</small>
    <div className="between"><h2>Centre allocation</h2><button className="light" onClick={load}>Refresh</button></div>
    {error&&<p role="alert">{error}</p>}
    {!data&&!error&&<p>Loading examination…</p>}
    {data&&<>
      <article>
        <div className="columns totals">
          <div><small>Eligible</small><h2>{data.eligible.toLocaleString()}</h2></div>
          <div><small>Active seats</small><h2>{active?.allocated??0}</h2></div>
          <div><small>Without a seat</small><h2>{Math.max(0,data.eligible-(active?.allocated??0))}</h2></div>
        </div>
        <p>{data.centres.length} centres · {data.capacity.toLocaleString()} seats across three shifts · {active?'Active version '+active.version:'No active version'}</p>
        <button disabled={!!running||loading||!data.eligible} onClick={start}>{loading?'Requesting…':running?'Allocation in progress':'Run allocation'}</button>
        {!data.eligible&&<p>No eligible candidates yet.</p>}
        {current&&<section className="placement">
          <h3>Run {current.version} · {current.state}</h3>
          {current.error&&<p role="alert">{current.error}</p>}
          {current.state==='INCOMPLETE'&&<p role="alert">{current.total-current.allocated} unallocated. This run was not activated.</p>}
          {current.output&&<><p>Assigned in this run · {current.allocated} / {current.total}</p>
            <small>Assignment SHA-256</small><code>{current.output}</code>
            <small>Input SHA-256</small><code>{current.input}</code>
            {previous?.output&&<p>{current.input!==previous.input?'Inputs changed':previous.output===current.output?'Identical to previous run':'Assignment mismatch'}</p>}</>}
        </section>}
      </article>
      <Campaign/>
      <ScanPanel/>
      <ScorePanel/>
      <h2>Centre utilization</h2>
      <div className="capacity"><table><thead><tr><th>Centre</th><th>District</th><th>Assigned</th><th>Capacity</th></tr></thead>
      <tbody>{data.centres.map(c=><tr key={c.code}><td>{c.code}</td><td>{c.district}</td>
        <td>{used.get(c.code)?.used??0}</td><td>{used.get(c.code)?.capacity??c.capacity*3}</td></tr>)}</tbody></table></div>
      <p>Capacity in the table reflects the active version, or configured inventory before the first run. Payment controls remain available through the reviewer API.</p>
    </>}
  </>
}
function useStatus<T>(path:string){
  const [data,setData]=useState<T>()
  const [error,setError]=useState(false)
  useEffect(()=>{
    let active=true,timer:number
    async function poll(){
      try{const v=await read<T>(path);if(active){setData(v);setError(false)}}
      catch{if(active)setError(true)}
      if(active)timer=window.setTimeout(poll,5000)
    }
    void poll()
    return ()=>{active=false;clearTimeout(timer)}
  },[path])
  return {data,error}
}
function CandidateCard(){
  const {data,error}=useStatus<{state:string;version:number}>('mine/card')
  if(error)return <p role="alert">Card status unavailable. Retrying…</p>
  if(data?.state==='READY')return <p>Admit card ready · Version {data.version} · <a href="/api/exam/mine/card/download">Download Admit Card</a></p>
  if(!data)return <p>Checking admit card…</p>
  return <p>{data.state==='AWAITING'?'Awaiting admit card generation':
    ['FAILED','INVALIDATED'].includes(data.state)?'Admit card unavailable. Contact the reviewer.':'Generating your admit card…'}</p>
}
function Campaign(){
  const path=base+'/cards'
  const {data:c,error}=useStatus<{version:number;expected:number;ready:number;processing:number;failed:number;state:string}|null>(path)
  const [message,setMessage]=useState('')
  async function retry(){
    try{
      const res=await fetch('/api/exam/'+path,{method:'POST',headers:{'X-Portal':'1','Content-Type':'application/json'},body:'{}'})
      setMessage(res.ok?'Recovery requested.':'Unable to request recovery.')
    }catch{setMessage('Recovery unavailable.')}
  }
  return <article><h2>Admit cards</h2>
    {error?<p role="alert">Campaign unavailable. Retrying…</p>:c?<>
      <small>Campaign · Allocation v{c.version} · {c.state}</small>
      <h3>{c.ready} / {c.expected} ready</h3>
      <progress value={c.ready} max={c.expected} aria-label="Cards ready"/>
      <p>{c.expected-c.ready-c.failed-c.processing} pending · {c.processing} processing · {c.failed} failed</p>
      {!!c.failed&&<button onClick={retry}>Retry failed batches</button>}
    </>:<p>{c===null?'Generation starts after allocation.':'Checking campaign…'}</p>}
    <p role="status">{message}</p></article>
}
export function Verification(){
  const [message,setMessage]=useState('Checking current version…')
  useEffect(()=>{
    const token=location.hash.slice(8)
    if(!/^[\w-]{24}$/.test(token)){setMessage('Invalid or superseded admit card');return}
    const check=async()=>{
      try{
        const res=await fetch('/api/exam/verify/'+token,{cache:'no-store'})
        setMessage(res.status===404?'Invalid or superseded admit card':
          res.ok&&(await res.json()).valid?'Valid admit card':'Verification unavailable')
      }catch{setMessage('Verification unavailable')}
    }
    void check()
    const timer=setInterval(check,10000)
    return ()=>clearInterval(timer)
  },[])
  return <main><article><small>ParikshaHub · Fictional examination board</small>
    <h2>Admit card verification</h2><p role="status">{message}</p><a href="/">Candidate portal</a></article></main>
}
