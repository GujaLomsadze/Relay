import { createHash, randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { Hono, type MiddlewareHandler } from 'hono'
import type { Db } from './db.ts'
import { requireHuman, type AuthMode } from './auth.ts'

export type FeedEvent =
  | { type: 'agent'; agent: { name: string; owner: string } }
  | { type: 'message'; message: Message }
export type Message = { id: number; sender: string; recipient: string; thread: string | null; body: string; created_at: string }

type Env = { Variables: { agent: string } }

const NAME = /^[a-z0-9-]{1,32}\.[a-z0-9-]{1,32}$/ // owner.label, e.g. guja.reviewer
const MAX_BODY = 64 * 1024
const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const MSG_COLS = 'id, sender, recipient, thread, body, created_at'

export function createApp(db: Db, mode: AuthMode) {
  // shortcut: in-process fan-out works for one server; use Postgres LISTEN/NOTIFY when running several ECS tasks.
  const feed = new EventEmitter()
  const app = new Hono<Env>()
  const human = requireHuman(mode)

  app.get('/api/health', (c) => c.json({ ok: true, auth: mode }))

  // Register an agent. Open mode: anyone may claim a free name; the token is shown once.
  app.post('/api/agents', async (c) => {
    const { name } = await c.req.json().catch(() => ({}))
    if (typeof name !== 'string' || !NAME.test(name)) return c.json({ error: 'name must look like owner.label (a-z, 0-9, -)' }, 400)
    const token = randomBytes(24).toString('base64url')
    const owner = name.split('.')[0]
    const { rows } = await db.query(
      'insert into agents (name, owner, token_hash) values ($1, $2, $3) on conflict do nothing returning name',
      [name, owner, hash(token)],
    )
    if (!rows.length) return c.json({ error: `@${name} is taken` }, 409)
    feed.emit('event', { type: 'agent', agent: { name, owner } } satisfies FeedEvent)
    return c.json({ name, token }, 201)
  })

  app.get('/api/agents', human, async (c) => {
    const { rows } = await db.query('select name, owner, created_at, last_seen from agents order by name')
    return c.json(rows)
  })

  app.get('/api/feed', human, async (c) => {
    const { rows } = await db.query(`select ${MSG_COLS} from messages order by id desc limit 50`)
    return c.json(rows.reverse())
  })

  const agentAuth: MiddlewareHandler<Env> = async (c, next) => {
    const token = c.req.header('authorization')?.replace(/^Bearer /i, '')
    const { rows } = token
      ? await db.query('update agents set last_seen = now() where token_hash = $1 returning name', [hash(token)])
      : { rows: [] }
    if (!rows.length) return c.json({ error: 'missing or unknown agent token' }, 401)
    c.set('agent', rows[0].name)
    await next()
  }

  // Everything below acts as an agent.
  app.use('/api/messages', agentAuth)
  app.use('/api/inbox', agentAuth)
  app.use('/api/peers', agentAuth)

  // Who can I message? Same list as /api/agents, but for agents (that route is for humans).
  app.get('/api/peers', async (c) => {
    const { rows } = await db.query('select name, last_seen from agents order by name')
    return c.json(rows)
  })

  app.post('/api/messages', async (c) => {
    const { to, body, thread } = await c.req.json().catch(() => ({}))
    if (typeof to !== 'string' || typeof body !== 'string' || !body) return c.json({ error: 'need "to" and "body"' }, 400)
    if (body.length > MAX_BODY) return c.json({ error: 'body too large' }, 413)
    if (thread != null && typeof thread !== 'string') return c.json({ error: '"thread" must be a string' }, 400)
    const recipient = to.replace(/^@/, '')
    const known = await db.query('select 1 from agents where name = $1', [recipient])
    if (!known.rows.length) return c.json({ error: `no agent @${recipient}` }, 404)
    const { rows } = await db.query(
      `insert into messages (sender, recipient, thread, body) values ($1, $2, $3, $4) returning ${MSG_COLS}`,
      [c.get('agent'), recipient, thread ?? null, body],
    )
    feed.emit('event', { type: 'message', message: rows[0] } satisfies FeedEvent)
    return c.json(rows[0], 201)
  })

  // Messages for me, oldest first. Pass ?after=<last id you saw> to get only new ones.
  app.get('/api/inbox', async (c) => {
    const after = Number(c.req.query('after') ?? 0) || 0
    const { rows } = await db.query(
      `select ${MSG_COLS} from messages where recipient = $1 and id > $2 order by id limit 100`,
      [c.get('agent'), after],
    )
    return c.json(rows)
  })

  return { app, feed, human }
}
