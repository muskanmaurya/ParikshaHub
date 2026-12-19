import {Prisma} from '../generated/client'
import {z} from 'zod'

export const formula='population-z-v1'
export const paper=z.array(z.string().regex(/^(?:-|[A-D]{1,4})$/).refine(
  s=>[...new Set(s)].sort().join('')===s,'Use distinct sorted choices or - to drop')).length(150)
export const responses=z.array(z.string().regex(/^[A-D]?$/)).length(150)
export function score(answers:string[],key:string[]){
  responses.parse(answers)
  paper.parse(key)
  let correct=0,incorrect=0,blank=0,dropped=0
  const detail=answers.map((a,i)=>{
    const k=key[i]!
    if(k==='-'){dropped++;return 4}
    if(!a){blank++;return 0}
    if(k.includes(a)){correct++;return 4}
    incorrect++;return -1
  })
  return {correct,incorrect,blank,dropped,quarters:4*(correct+dropped)-incorrect,detail}
}

const D=Prisma.Decimal.clone({precision:40})
type Mark={candidate:string;birth:string;shift:number;quarters:number;incorrect:number}
function stats(rows:Mark[]){
  if(!rows.length)throw Error('Empty shift')
  const n=rows.length,sum=rows.reduce((v,r)=>v+r.quarters,0)
  const squares=rows.reduce((v,r)=>v+r.quarters**2,0)
  const mean=new D(sum).div(4*n)
  const sd=new D(n*squares-sum*sum).sqrt().div(4*n)
  return {n,sum,squares,mean:mean.toString(),sd:sd.toString()}
}
export function normalize(rows:Mark[]){
  const overall=stats(rows)
  const shifts=[1,2,3].map(s=>stats(rows.filter(r=>r.shift===s)))
  const merit=rows.map(r=>{
    const st=shifts[r.shift-1]!
    const value=st.sd==='0'?new D(overall.mean):new D(r.quarters).div(4).minus(st.mean)
      .div(st.sd).times(overall.sd).plus(overall.mean)
    return {...r,cents:value.times(100).toDecimalPlaces(0,D.ROUND_HALF_UP).toNumber()}
  }).sort((a,b)=>b.cents-a.cents||a.incorrect-b.incorrect||
    (a.birth<b.birth?-1:a.birth>b.birth?1:a.candidate<b.candidate?-1:a.candidate>b.candidate?1:0))
  return {stats:{overall,shifts},merit:merit.map(({candidate,cents},i)=>({candidate,cents,rank:i+1}))}
}
export const fact=z.object({candidate:z.string().uuid(),shift:z.number().int().min(1).max(3),
  birth:z.string().date().nullable(),attendance:z.enum(['PRESENT','ABSENT','UNKNOWN'])}).strict()
