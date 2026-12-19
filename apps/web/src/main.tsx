import {Results} from './Results'
import {Explanation} from './ScorePanel'
import {Verification,AllocationDashboard,PlacementCard} from './Allocation'
import { useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'

type User={email:string;admin:boolean}
type Exam={title:string;opens:string;closes:string;payBy:string}
type Profile={name:string;birth:string;ground:boolean;scribe:boolean}
type Application={id:string;districts:number[];stage:'DRAFT'|'SUBMITTED'|'PAID'|'WAIVED';
  photo:{sha256:string}|null;payment:{outcome:string;reference:string;amount:number}|null;
  history:{transition:string;at:string}[]}
type Data={profile:Profile|null;waiver:boolean;application:Application|null}
const prefix='/api/application/'
const date=(s:string)=>new Date(s).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit'})+' IST'
const district=(n:number)=>'District '+String(n).padStart(2,'0')
const money=(n:number)=>'₹'+(n/100).toFixed(2)
const labels:Record<string,string>={DRAFT:'Draft',SUBMITTED:'Fee due',WAIVED:'Fee waived',PAID:'Paid',PENDING:'Processing',UNKNOWN:'Awaiting confirmation',FAILED:'Payment failed',REVIEW:'Under review',SUCCEEDED:'Paid'}
const steps=['Details','Photograph','Review','Payment','Status']
const go=(page:string)=>{location.hash=page;window.scrollTo(0,0)}
async function request<T>(path:string,body?:object,method=body?'POST':'GET'):Promise<T>{
  const file=body instanceof File
  const res=await fetch(prefix+path,{method,headers:{'x-portal':'1',...(body?{'Content-Type':file?body.type:'application/json'}:{})},
    body:file?body:JSON.stringify(body)})
  if(res.status===204)return undefined as T
  const result=await res.json().catch(()=>({error:'Request failed. Check your connection and try again.'}))
  if(!res.ok)throw new Error(result.error)
  return result
}
function Illustration(){
  return <svg className="drawing" viewBox="0 0 360 300" aria-hidden="true">
    <circle cx="179" cy="155" r="131" fill="#17467a"/>
    <circle cx="179" cy="155" r="114" fill="none" stroke="#4679a9" strokeDasharray="3 7"/>
    <g transform="rotate(-9 170 150)">
      <rect x="89" y="47" width="174" height="221" rx="10" fill="#82bce7"/>
      <rect x="98" y="39" width="174" height="221" rx="9" fill="#f5faff"/>
      <rect x="148" y="30" width="76" height="22" rx="6" fill="#5aa1e5"/>
      <rect x="118" y="74" width="86" height="8" rx="4" fill="#153a66"/>
      <rect x="118" y="91" width="61" height="5" rx="2" fill="#afc5dc"/>
      <rect x="218" y="68" width="34" height="38" rx="4" fill="#daeaf9"/>
      <circle cx="235" cy="82" r="7" fill="#6495c2"/><path d="M222 103q13-26 26 0" fill="#6495c2"/>
      {[122,154,186,218].map(y=><g key={y} transform={'translate(119 '+y+')'}>
        <rect width="15" height="15" rx="3" fill="#c5e6e3"/><path d="M3 7l4 4 8-10" stroke="#047568" strokeWidth="3" fill="none"/>
        <rect x="28" y="1" width="94" height="5" rx="2" fill="#81a2c7"/><rect x="28" y="11" width="64" height="4" rx="2" fill="#ceddec"/>
      </g>)}
    </g>
    <g transform="rotate(28 280 165)"><rect x="270" y="85" width="17" height="128" rx="3" fill="#ffbd56"/><path d="M270 213h17l-9 24z" fill="#ffe2b8"/><path d="M275 229h6l-3 8z" fill="#142f51"/><rect x="270" y="96" width="17" height="8" fill="#f4e1bd"/></g>
  </svg>
}
// Local reviewer aid. Send the generated image through the normal upload API.
async function demoImage() {
  const canvas=document.createElement('canvas')
  canvas.width=240
  canvas.height=300
  const ctx=canvas.getContext('2d')!
  ctx.fillStyle='#dce9f7'
  ctx.fillRect(0,0,240,300)
  ctx.fillStyle='#386596'
  for (const [x,y,r] of [[120,105,54],[120,284,102]] as const) {
    ctx.beginPath()
    ctx.arc(x,y,r,0,2*Math.PI)
    ctx.fill()
  }
  ctx.fillStyle='white'
  ctx.font='bold 22px sans-serif'
  ctx.textAlign='center'
  ctx.fillText('DEMO',120,260)
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('Image unavailable'))))
  return new File([blob],'demo.png',{type:'image/png'})
}
function Portal(){
  const [user,setUser]=useState<User|null>(null),[data,setData]=useState<Data|null>(null),[exam,setExam]=useState<Exam>()
  const [path,setPath]=useState(location.hash.slice(1)),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [loading,setLoading]=useState(true)
  const a=data?.application,p=data?.profile,pay=a?.payment
  const base='applications/'+a?.id
  const refresh=async()=>setData(await request<Data>('applications'))
  const run=async(fn:()=>Promise<void>)=>{
    setError('');setBusy(true)
    try{await fn()}catch(e){setError(e instanceof Error?e.message:'Please retry')}finally{setBusy(false)}
  }
  useEffect(()=>{
    const change=()=>{setPath(location.hash.slice(1));setError('')}
    window.addEventListener('hashchange',change)
    void run(async()=>{
      setExam(await request<Exam>('exam'))
      const me=await request<User>('me').catch(()=>null)
      setUser(me)
      if(me&&!me.admin)await refresh()
    }).finally(()=>setLoading(false))
    return ()=>window.removeEventListener('hashchange',change)
  },[])
  const waiting=pay && ['PENDING','UNKNOWN'].includes(pay.outcome)
  useEffect(()=>{
    if(!waiting || !user)return
    const timer=setInterval(()=>{void refresh().catch(()=>setError('Unable to refresh status. Please reload.'))},2500)
    return ()=>clearInterval(timer)
  },[waiting,user])
  const draft=a?.stage==='DRAFT'
  const next=!a?'details':draft?(a.photo?'review':'photo'):a.stage==='SUBMITTED'&&!pay?'payment':'status'
  const page=!user?(['login','register'].includes(path)?path:'home'):user.admin?'admin':
    path==='details'&&(!a||draft)?'details':path==='photo'&&draft?'photo':
    path===next?next:'dashboard'
  const status=pay?.outcome??a?.stage??''
  const step=['details','photo','review','payment','status'].indexOf(page)
  const submit=(fn:(form:FormData)=>Promise<void>)=>(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault()
    const form=new FormData(e.currentTarget)
    void run(()=>fn(form))
  }
  const action=(text:string,target:string)=><button onClick={()=>go(target)}>{text} <span>→</span></button>
  const badge=<strong className={'badge '+status}>{labels[status]}</strong>
  const photo=a?.photo&&<img className="portrait" src={prefix+base+'/photo?v='+a.photo.sha256} alt="Uploaded candidate"/>
  const progress=<ol>{steps.map((s,i)=><li key={s} aria-current={i===step?'step':undefined} className={i<=step?'active':''}>{i+1}. {s}</li>)}</ol>
  const summary=a&&p&&<div className="summary">{photo}<div><h3>{p.name}</h3><p>Born {p.birth}</p><p>{a.districts.map(district).join(' → ')}</p><p>{[p.ground&&'Ground floor',p.scribe&&'Scribe'].filter(Boolean).join(' · ')||'No accommodations requested'}</p></div></div>
  return <>
    <header><nav><a className="brand" href="#home"><b>PH</b>ParikshaHub</a>
      <div className="row">{user?<><a href="#dashboard">{user.admin?'Reviewer':'Dashboard'}</a><button className="light" disabled={busy} onClick={()=>run(async()=>{
        await request('logout',{});setUser(null);setData(null);go('home')
      })}>Sign out</button></>:<><a href="#login">Sign in</a><button onClick={()=>go('register')}>Register</button></>}</div>
    </nav></header>
    <main className={page==='home'?'wide':page==='login'||page==='register'?'narrow':''}>
    {error&&<div role="alert">{error}</div>}
    {loading?<p role="status">Loading portal…</p>:<>
    {page==='home'&&<><section className="hero"><div><small>Candidate portal &nbsp; / &nbsp; Demo</small>
      <h1>State recruitment<br/>examination</h1>
      <p>Create your application, submit a photograph and track your examination fee in one place.</p>
      <div className="row">{action('Start application','register')}<a href="#login">Sign in</a></div></div>
      <Illustration/></section>
      <section className="facts"><div><small>Applications close</small><h3>{exam&&date(exam.closes)}</h3></div>
      <div><small>Examination fee</small><h3>₹500 · Full waiver if eligible</h3></div>
      <div><small>Photograph</small><h3>JPEG or PNG · Up to 1 MiB</h3></div></section>
      <h2>Before you apply</h2><div className="columns">{['Use a fictional name and date of birth. Never enter real personal data.','Choose three different districts in order of preference.','Prepare a synthetic photograph. All payments are simulated.'].map((s,i)=><article key={i}><b>0{i+1}</b><p>{s}</p></article>)}</div></>}
    {(page==='login'||page==='register')&&<article><small>Candidate access</small><h2>{page==='login'?'Sign in':'Create an account'}</h2>
      <p>Demo only. Use a synthetic email and a unique test password.</p>
      <form onSubmit={submit(async form=>{
        const me=await request<User>(page,Object.fromEntries(form))
        setUser(me)
        if(!me.admin)await refresh()
        go('dashboard')
      })}><label>Email address<input type="email" name="email" autoComplete="username" required/></label>
      <label>Password<input type="password" name="password" minLength={10} maxLength={128} placeholder="At least 10 characters" autoComplete={page==='login'?'current-password':'new-password'} required/></label>
      <button disabled={busy}>{busy?'Please wait…':page==='login'?'Sign in':'Create account'}</button>
      <a href={page==='login'?'#register':'#login'}>{page==='login'?'Create a new account':'Already registered? Sign in'}</a></form></article>}
    {page==='admin'&&<AllocationDashboard/>}
    {page==='dashboard'&&<><Results/><small>Candidate dashboard</small><h2>{p?'Welcome, '+p.name:'Your application'}</h2><p>{user?.email}</p>
      <article><div className="between"><h3>{exam?.title}</h3>{a&&badge}</div>
      {a?<>{summary}<p>Application ID · {a.id}</p></>:<p>No application yet. Save your details to start a draft.</p>}
      {(a?.stage==='PAID'||a?.stage==='WAIVED')&&<PlacementCard/>}
      <p>Submit by {exam&&date(exam.closes)}</p>
      {action(!a?'Start application':draft?'Continue application':next==='payment'?'Pay examination fee':'View status',next)}</article></>}
    {step>=0&&<><a href="#dashboard">← Dashboard</a>{progress}</>}
    {page==='details'&&<article><h2>Candidate details</h2><p>Use synthetic information only. All districts are fictional.</p>
      <form onSubmit={submit(async form=>{
        await request(a?base:'applications',{name:form.get('name'),birth:form.get('birth'),ground:form.has('ground'),scribe:form.has('scribe'),districts:form.getAll('district').map(Number)},a?'PUT':'POST')
        await refresh();go('photo')
      })}><label>Full name<input required name="name" minLength={2} maxLength={100} defaultValue={p?.name}/></label>
      <label>Date of birth<input type="date" name="birth" required defaultValue={p?.birth}/></label>
      <h3>District preferences</h3><div className="columns">{[0,1,2].map(i=><label key={i}>Choice {i+1}<select name="district" required defaultValue={a?.districts[i]??''}>
        <option value="">Select district</option>{Array.from({length:30},(_,n)=><option key={n} value={n+1}>{district(n+1)}</option>)}
      </select></label>)}</div>
      <h3>Accessibility</h3><label><input type="checkbox" name="ground" defaultChecked={p?.ground}/> I need a ground-floor seat</label>
      <label><input type="checkbox" name="scribe" defaultChecked={p?.scribe}/> I need a scribe</label>
      <button disabled={busy}>Save and continue →</button></form></article>}
    {page==='photo'&&<article><h2>Candidate photograph</h2><p>Upload a synthetic JPEG or PNG image up to 1 MiB.</p>
      {photo}<form onSubmit={submit(async form=>{
        const file=form.get('image') as File
        if(file.size>1048576)throw Error('Maximum size is 1 MiB')
        await request(base+'/photo',file,'PUT');await refresh();go('review')
      })}><label>Photograph<input type="file" required name="image" accept="image/png,image/jpeg"/></label>
      <button disabled={busy}>{busy?'Uploading…':'Upload and review'}</button>
      <button className="light" type="button" disabled={busy} onClick={()=>run(async()=>{
        await request(base+'/photo',await demoImage(),'PUT')
        await refresh();go('review')
      })}>Use a synthetic demo photo</button>
      {a?.photo&&<a href="#review">Keep existing photograph</a>}<a href="#details">Edit details</a></form></article>}
    {page==='review'&&<article><h2>Review your application</h2>{summary}
      <div className="row"><a href="#details">Edit details</a><a href="#photo">Replace photograph</a></div>
      <p>Fee · {data?.waiver?'Full waiver':'₹500'}</p><p>Submission locks your details and photograph for this demo.</p>
      <button disabled={busy} onClick={()=>run(async()=>{await request(base+'/submit',{});await refresh();go(data?.waiver?'status':'payment')})}>Submit application</button></article>}
    {page==='payment'&&<article><small>Simulated checkout</small><h2>Examination fee</h2><h2>₹500.00</h2>
      <p>Payment deadline · {exam&&date(exam.payBy)}</p><p>No real money or card details are involved. Check your status after initiating payment.</p>
      <button disabled={busy} onClick={()=>run(async()=>{await request(base+'/pay',{});await refresh();go('status')})}>{busy?'Sending…':'Simulate ₹500 payment'}</button></article>}
    {page==='status'&&a&&<article><div className="between"><h2>Application status</h2>{badge}</div>
      <p>{a.stage==='PAID'?'Fee confirmed. Your application is complete.':a.stage==='WAIVED'?'Full fee waiver applied. Your application is complete.':waiting?'Checking with the gateway. Do not pay again. This page refreshes automatically.':status==='REVIEW'?'Conflicting payment information needs reviewer attention. Do not pay again.':'Payment was unsuccessful. Contact the demo reviewer.'}</p>
      {pay&&<><h3>{money(pay.amount)}</h3><p>Reference · {pay.reference}</p></>}{summary}
      <h3>Activity</h3>{a.history.map((h,i)=><p className="between" key={i}><span>{h.transition.replace('.',' ')}</span><time>{date(h.at)}</time></p>)}
      <button disabled={busy} onClick={()=>run(refresh)}>Refresh status</button></article>}
    </>}</main>
    <footer>ParikshaHub · Fictional assessment demonstration · Synthetic data only</footer>
  </>
}
window.addEventListener('hashchange',e=>{
  if([e.oldURL,e.newURL].some(u=>/^#(verify|explain)\//.test(new URL(u).hash)))location.reload()
})
createRoot(document.getElementById('root')!).render(location.hash.startsWith('#verify/')?<Verification/>:location.hash.startsWith('#explain/')?<Explanation/>:<Portal/>)
