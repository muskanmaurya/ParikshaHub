import worker from '../services/exam-service/dist/card-worker.js'
const controller=new AbortController()
let limit=+process.argv[3]
const half=limit
process.on('SIGTERM',()=>controller.abort())
process.on('message',n=>{limit=n})
setInterval(()=>process.send({rss:process.resourceUsage().maxRSS}),5000).unref()
await worker.work(controller.signal,{run:process.argv[2],limit:()=>limit,uploaded:async(pack,part)=>{
  if(part===half&&limit===half+1){
    process.send({part,object:pack.object})
    await new Promise(()=>{}) // Test barrier after confirmed upload, before fenced commit.
  }
}})
process.exit(0)
