import { PrismaClient } from '../generated/client'
import { createApp } from '@parikshahub/shared'

const db = new PrismaClient()
export const app = createApp('application-service', () => db.$queryRaw`SELECT 1`)
export const disconnect = () => db.$disconnect()
