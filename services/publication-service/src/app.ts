import express,{type ErrorRequestHandler} from 'express'
import {createApp,systemClock,type Clock} from '@parikshahub/shared'
import {z} from 'zod'
import {db,fetchEdition,lookup} from './publication'

export function routes(clock:Clock){
  const api=express.Router()
  api.use(async(req,res,next)=>{
    res.set('Cache-Control','private, no-store')
    if(req.method!=='GET'&&req.get('x-portal')!=='1')return res.sendStatus(403)
    const r=await fetch('http://application-service:4001/me',{headers:{cookie:req.get('cookie')??''},signal:AbortSignal.timeout(4000)})
    if(!r.ok)return res.sendStatus(r.status===401?401:503)
    const user=z.object({id:z.string().uuid(),admin:z.boolean()}).parse(await r.json())
    if(!user.admin&&req.path!=='/mine')return res.sendStatus(403)
    res.locals.user=user
    next()
  })
  api.get('/mine',async(_,res)=>res.json(await lookup(res.locals.user.id,clock)))
  api.get('/admin/:exam',async(req,res)=>{
    const editions=await db.edition.findMany({where:{exam:req.params.exam},include:{schedule:true},orderBy:{version:'desc'}})
    res.json(editions.map(e=>({id:e.id,version:e.version,total:e.total,releaseAt:e.schedule?.releaseAt,
      state:!e.schedule?'READY':clock.now()<e.schedule.releaseAt?'SCHEDULED':'RELEASED'})))
  })
  api.post('/admin/:id/schedule',express.json({limit:'2kb'}),async(req,res)=>{
    const id=z.string().uuid().parse(req.params.id)
    const {releaseAt}=z.object({releaseAt:z.string().datetime().transform(s=>new Date(s))}).strict().parse(req.body)
    if(releaseAt.getTime()%60000!==0)return res.sendStatus(400)
    const row=await db.edition.findUnique({where:{id},include:{schedule:true,_count:{select:{results:true}}}})
    if(!row||row.total!==row._count.results)return res.sendStatus(409)
    if(row.schedule)return res.sendStatus(+row.schedule.releaseAt===+releaseAt?200:409)
    const current=await fetchEdition(id)
    if(!current.current||current.version!==row.version||current.exam!==row.exam||current.total!==row.total||
      releaseAt<=clock.now())return res.sendStatus(409)
    await db.schedule.create({data:{edition:id,releaseAt,reviewer:res.locals.user.id}})
    res.sendStatus(201)
  })
  const error:ErrorRequestHandler=(e,_,res,next)=>{
    if(res.headersSent)return next(e)
    res.locals.log.error({type:e.name},'Result request failed')
    res.sendStatus(e instanceof z.ZodError||e.status===400?400:e.code==='P2002'?409:503)
  }
  return api.use(error)
}
export const app=createApp('publication-service',()=>db.$queryRaw`SELECT 1`)
app.use(routes(systemClock))
export const disconnect=()=>db.$disconnect()
