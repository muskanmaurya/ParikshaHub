import { importExisting } from './domain'
import { prepareAllocationQueues, start } from '@parikshahub/shared'
import { app, disconnect, seed } from './app'

prepareAllocationQueues(process.env.AMQP_URL!).then(seed).then(importExisting).then(() => start(app, disconnect))
