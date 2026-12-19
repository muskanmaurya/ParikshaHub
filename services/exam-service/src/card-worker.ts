import {completedQueue,consume,supervise,log} from '@parikshahub/shared'
import {setTimeout as sleep} from 'node:timers/promises'
import {z} from 'zod'
import {db,demo} from './db'
import {completion,storage,claim,processJob,reconcileDemo,enumerate,type Pack} from './cards'

const stop=new AbortController()
const env=process.env
const prefetch=z.coerce.number().int().min(1).max(32).parse(env.CARD_PREFETCH??1)
const concurrency=z.coerce.number().int().min(1).max(8).parse(env.CARD_CONCURRENCY??2)
const batch=z.coerce.number().int().min(1).max(16).parse(env.CARD_BATCH??8)

export async function work(signal:AbortSignal,scope?:{
  run:string;limit:()=>number; uploaded:(p:Pack,part:number)=>Promise<void>
}){
  const client=storage('card-write')
  while(!signal.aborted){
    try{
      const current=await db.cardCampaign.findFirst({where:{state:'GENERATING',
        ...(scope?{run:scope.run,synthetic:true}:{synthetic:false,allocation:{exam:demo}})}})
      if(!current){await sleep(500);continue}
      // Give the next free slot to urgent recovery before enumerating or claiming bulk work.
      let job=scope?undefined:await claim(current.run,undefined,true)
      if(!job){
        if(!scope&&current.queued<current.expected)await enumerate(current.run,batch)
        job=await claim(current.run,scope?.limit())
      }
      if(!job){await sleep(350);continue}
      await processJob(client,job,current.correlation,scope?p=>scope.uploaded(p,job.part):undefined)
    }catch(err){
      log.error({reason:err instanceof Error?err.message.slice(-200):'unknown'},'Job store unavailable')
      await sleep(1500)
    }
  }
}

async function main(){
  for(const name of ['SIGTERM','SIGINT'])process.once(name,()=>{
    stop.abort()
    setTimeout(()=>process.exit(1),8500).unref()
  })
  await reconcileDemo()
  const events=supervise(env.AMQP_URL!,stop.signal,(model,signal,fail)=>
    consume(model,{...completedQueue,prefetch},completion,signal,fail))
  await Promise.all([events,...Array.from({length:concurrency},()=>work(stop.signal))])
}
if(require.main===module)main().finally(()=>db.$disconnect())
