import { createHash } from 'node:crypto'

export const algorithm = 'preference-rounds-v1'
// Milliseconds UTC. This tuple is also the immutable JSON input stored on each decision.
export type Applicant = [string,string,number,number,number[],boolean,boolean,number,string]
export type Slot = {slot:number,district:number,capacity:number,ground:number,scribes:number}
type Pool = {slot:number, next:number, last:number}
const compare = (a:string,b:string) => a < b ? -1 : a > b ? 1 : 0

export function allocate(rows: Applicant[], inventory: Slot[]) {
  const slots = [...inventory].sort((a,b)=>a.slot-b.slot)
  const pools = Array.from({length:31},()=>[[] as Pool[],[] as Pool[],[] as Pool[]])
  let groundLeft=0, scribesLeft=0, needGround=0, needScribe=0
  const input=createHash('sha256'), output=createHash('sha256')
  input.update(algorithm+'\n')
  for (const s of slots) {
    const {slot,district,capacity,ground,scribes}=s
    if (!(district>=1 && district<=30 && capacity>=ground && ground>=scribes && scribes>=0))
      throw Error('Invalid inventory')
    input.update(JSON.stringify([slot,district,capacity,ground,scribes])+'\n')
    groundLeft+=ground
    scribesLeft+=scribes
    const add=(kind:number,first:number,last:number)=>{
      if(first<=last)pools[district]![kind]!.push({slot,next:first,last})
    }
    add(0,ground+1,capacity)
    add(1,scribes+1,ground)
    add(2,1,scribes)
  }
  for(const group of pools) for(const pool of group)pool.reverse()
  const ordered=Array.from(rows.keys()).sort((i,j)=>rows[i]![2]-rows[j]![2] || compare(rows[i]![0],rows[j]![0]))
  for(const i of ordered) {
    const a=rows[i]!
    input.update(JSON.stringify(a)+'\n')
    if(a[5]||a[6]) needGround++
    if(a[6]) needScribe++
  }
  const codes=new Int32Array(rows.length), ranks=new Uint8Array(rows.length)
  let allocated=0
  function tryDistrict(i:number,district:number,rank:number) {
    const a=rows[i]!
    const min=a[6]?2:a[5]?1:0
    for(let kind=min;kind<3;kind++){
      // Flexible applicants may only consume surplus reserved inventory.
      if(kind>0 && min===0 && groundLeft<=needGround)continue
      if(kind===2 && min<2 && scribesLeft<=needScribe)continue
      const list=pools[district]![kind]!
      const pool=list[list.length-1]
      if(!pool)continue
      codes[i]=pool.slot*2048+pool.next++
      ranks[i]=rank
      if(pool.next>pool.last)list.pop()
      if(kind>0)groundLeft--
      if(kind===2)scribesLeft--
      if(min>0)needGround--
      if(min===2)needScribe--
      allocated++
      return true
    }
    return false
  }
  for(let rank=1;rank<=3;rank++)for(const i of ordered){
    if(!codes[i])tryDistrict(i,rows[i]![4][rank-1]!,rank)
  }
  for(const i of ordered){
    if(!codes[i])for(let d=1;d<=30;d++)if(tryDistrict(i,d,4))break
    output.update(rows[i]![0]+'|'+rows[i]![1]+'|'+codes[i]+'|'+ranks[i]+'\n')
  }
  return {codes,ranks,allocated,input:input.digest('hex'),output:output.digest('hex')}
}
