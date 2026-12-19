import { start } from '@parikshahub/shared'
import { app, disconnect, seed } from './app'

seed().then(() => start(app, disconnect))
