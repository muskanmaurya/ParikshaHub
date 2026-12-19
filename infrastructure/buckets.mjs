import { Client } from 'minio'

const storage = new Client({
  endPoint: 'minio', port: 9000, useSSL: false,
  accessKey: process.env.MINIO_ROOT_USER,
  secretKey: process.env.MINIO_ROOT_PASSWORD
})
for (const bucket of ['candidate-photos', 'admit-cards', 'answer-sheets']) {
  if (!await storage.bucketExists(bucket)) await storage.makeBucket(bucket)
  await storage.setBucketPolicy(bucket, '')
  const response = await fetch('http://minio:9000/' + bucket)
  if (response.status !== 403) throw new Error(bucket + ' anonymous status ' + response.status)
  console.log(bucket, 'private', response.status)
}

import {randomBytes} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
const path = '/app/photo-access/key'
if (!existsSync(path)) writeFileSync(path, randomBytes(24).toString('hex'),{flag:'wx',mode:0o600})
const policy = {Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['s3:GetObject','s3:PutObject'],Resource:['arn:aws:s3:::candidate-photos/*']}]}
writeFileSync('/tmp/photos.json',JSON.stringify(policy))
function mc(...args) {
  try {
    return execFileSync('mc',['--config-dir','/tmp/config',...args],{stdio:'pipe'}).toString()
  } catch (error) {
    console.error('MinIO configuration failed',args.slice(0,3).join(' '))
    process.exit(1)
  }
}
mc('alias','set','local','http://minio:9000',process.env.MINIO_ROOT_USER,process.env.MINIO_ROOT_PASSWORD)
mc('admin','policy','create','local','portal-photos','/tmp/photos.json')
mc('admin','user','add','local','portal-photos',readFileSync(path,'utf8'))
if (!mc('admin','user','info','local','portal-photos').match(/PolicyName:\s*portal-photos/))
  mc('admin','policy','attach','local','portal-photos','--user','portal-photos')

for (const role of ['card-read','card-write','card-auth']) {
  const file='/app/'+role+'/key'
  if (!existsSync(file)) writeFileSync(file,randomBytes(24).toString('hex'),{flag:'wx',mode:0o600})
  if (role==='card-auth')continue
  const Action=role==='card-read'?['s3:GetObject']:['s3:GetObject','s3:PutObject']
  const rule={Version:'2012-10-17',Statement:[{Effect:'Allow',Action,Resource:['arn:aws:s3:::admit-cards/*']}]}
  writeFileSync('/tmp/card.json',JSON.stringify(rule))
  mc('admin','policy','create','local',role,'/tmp/card.json')
  mc('admin','user','add','local',role,readFileSync(file,'utf8'))
  if (!new RegExp('PolicyName:\\s*'+role).test(mc('admin','user','info','local',role)))
    mc('admin','policy','attach','local',role,'--user',role)
}
for(const file of ['/app/pub-key/key','/app/scan-key/key','/app/scan-store/key',...Array.from({length:30},(_,i)=>'/app/scan-hubs/hub-'+(i+1))]){
  if(!existsSync(file))writeFileSync(file,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600})
}
policy.Statement[0].Resource=['arn:aws:s3:::answer-sheets/v1/*']
writeFileSync('/tmp/scans.json',JSON.stringify(policy))
mc('admin','policy','create','local','scan-store','/tmp/scans.json')
mc('admin','user','add','local','scan-store',readFileSync('/app/scan-store/key','utf8'))
if(!/PolicyName:\s*scan-store/.test(mc('admin','user','info','local','scan-store')))
  mc('admin','policy','attach','local','scan-store','--user','scan-store')
