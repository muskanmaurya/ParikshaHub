import worker from '../services/evaluation-service/dist/score-worker.js'
const job=await worker.db.calculation.findUniqueOrThrow({where:{id:process.argv[2]}})
await worker.processCampaign(job,async()=>{
  process.channel.ref() // Keep the IPC barrier alive until the parent sends SIGKILL.
  process.send('checkpoint')
  await new Promise(()=>{})
})
process.exit(1)
