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
