import {db,scenario} from './support.mjs'
try { await scenario() }
catch(error) { console.error('FAIL Scenario 1',error); process.exitCode=1 }
finally { await db.$disconnect() }
