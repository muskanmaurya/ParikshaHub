import {consume,supervise,resultQueue} from '@parikshahub/shared'
import {db,project} from './publication'
const stop=new AbortController()
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>stop.abort())
supervise(process.env.AMQP_URL!,stop.signal,(model,signal,fail)=>
  consume(model,resultQueue,project,signal,fail)).finally(()=>db.$disconnect())
