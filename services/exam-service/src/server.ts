import { start } from '@parikshahub/shared'
import { app, disconnect } from './app'

import { seed } from './db'
import { prepareAllocationQueues } from '@parikshahub/shared'
prepareAllocationQueues(process.env.AMQP_URL!).then(()=>seed()).then(()=>start(app,disconnect))
