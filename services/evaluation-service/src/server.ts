import {start,prepareScanQueues} from '@parikshahub/shared'
import {app,disconnect} from './app'
prepareScanQueues(process.env.AMQP_URL!).then(()=>start(app,disconnect))
