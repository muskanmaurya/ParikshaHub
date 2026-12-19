import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {db,fixture,reviewer,finish,session} from '../scenarios/allocation.mjs'
import {execute} from '../scenarios/card-run.mjs'
import {downloadCheck} from '../scenarios/card-live.mjs'
import cards from '../services/exam-service/dist/cards.js'
const {claim,processJob,storage}=cards
test('private download, pending, real photo, QR, inbox replay and supersession',()=>downloadCheck(true))
test('parallel claims, expired upload, duplicate finalization, revoked token and storage failures',async()=>{
  const api=await reviewer(),exam=await fixture(6)
  const {id:run}=await api('admin/'+exam+'/runs',{request:randomUUID()},'POST',202)
  const a=await finish(api,exam,run)
  await db.$transaction(tx=>cards.startCampaign(tx,run,true))
  await Promise.all([cards.enumerate(run,2),cards.enumerate(run,2)])
  await db.cardJob.update({where:{run_part:{run,part:4}},data:{state:'URGENT'}})
  const expedited=await claim(run,undefined,true)
  assert.equal(expedited.part,4)
  const jobs=[...await Promise.all([claim(run),claim(run)]),expedited]
  assert.equal(new Set(jobs.map(j=>j.part)).size,3)
  assert.equal(await claim(run),undefined)
  const [old,temp,fail]=jobs
  const writer=storage('card-write'),reader=storage('card-read')
  const due=async j=>db.cardJob.update({where:{run_part:{run,part:j.part}},data:{due:new Date(0)}})
  const pack=await cards.makePack(old)
  await cards.upload(writer,pack)
  await due(old)
  const fresh=await claim(run)
  await assert.rejects(cards.finish(old,pack),/Lease lost/)
  assert.equal((await cards.makePack(fresh)).object,pack.object)
  await processJob(writer,fresh,a.correlation)
  await assert.rejects(cards.finish(fresh,pack),/Lease lost/)
  const token=pack.cards[0].token
  await db.admitCard.update({where:{token},data:{invalidated:new Date()}})
  await session()('verify/'+token,undefined,'GET',404)
  await processJob(reader,temp,a.correlation)
  assert.equal((await due(temp)).state,'QUEUED')
  await processJob(writer,await claim(run),a.correlation)
  let job=fail
  for(let i=1;i<=4;i++){
    await processJob(reader,job,a.correlation)
    if(i<4){await due(job);job=await claim(run)}
  }
  assert.equal(await db.cardFailure.count({where:{run}}),5)
  const c=await db.cardCampaign.findUniqueOrThrow({where:{run}})
  assert.deepEqual([c.state,c.ready,c.failed],['FAILED',4,2])
  assert.equal(await db.admitCard.count({where:{run}}),4)
})
test('1000 card crash smoke with actual SIGKILL and full storage audit',()=>execute(1000))
