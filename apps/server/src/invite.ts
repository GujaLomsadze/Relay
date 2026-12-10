// Make a one-time sign-up link from the server machine, without the dashboard.
// Recovery when every admin lost their passkey: node apps/server/src/invite.ts --admin
import { parseArgs } from 'node:util'
import { createInvite } from './auth.ts'
import { openDb } from './db.ts'

const { values } = parseArgs({ options: { admin: { type: 'boolean' }, days: { type: 'string', default: '1' } } })
const origin = (process.env.RELAY_ORIGIN ?? '').replace(/\/+$/, '')
if (!origin) throw new Error('set RELAY_ORIGIN (the URL people open), as for the server')
const days = Number(values.days)
if (days !== 1 && days !== 7) throw new Error('--days must be 1 or 7')

const db = await openDb(process.env.DATABASE_URL ?? './data/pg')
console.log(`${values.admin ? 'Admin invite' : 'Invite'} (works once, for ${days} day${days > 1 ? 's' : ''}):\n  ${await createInvite(db, origin, { admin: values.admin, days })}`)
process.exit(0) // a pg pool would keep the process alive
