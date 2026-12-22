import { EventEmitter } from 'node:events'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Db } from './db.ts'
import { fromElsewhere, hash, requireHuman, secret, type AuthMode, type User } from './auth.ts'
import { accountRoutes, body, machineUser } from './accounts.ts'
import { adminRoutes } from './admin.ts'
import { githubRoutes, type GitHubConfig } from './github.ts'
import { passkeyRoutes } from './passkey.ts'

export type Agent = {
  name: string; owner: string; role: string | null; human: boolean
  project: string | null // null = not tied to one. In a project the handle ends in it: builder.invoices
  choices: string[] | null // answers a stuck agent offers
  status: Status; note: string | null; status_at: string | null; last_seen: string | null
}
export type Message = {
  id: number; sender: string; recipient: string; thread: string | null; body: string
  created_at: string; delivered_at: string | null
}
export type StatusChange = { id: number; agent: string; status: Status; note: string | null; at: string }

// The dashboard gets these live (WS) and as history (/api/feed), in the same shape.
export type FeedEvent =
  | { type: 'agent'; agent: Agent }
  | { type: 'message'; message: Message }
  | { type: 'status'; status: StatusChange }
  | { type: 'delivered'; ids: number[]; at: string }

export const STATUSES = ['idle', 'working', 'needs_you', 'blocked', 'done'] as const
type Status = (typeof STATUSES)[number]

type Env = { Variables: { agent: string; user: User } }

// A handle, not a person: @reviewer, @nika-qa, @ci.bot. Who connected it is kept as "owner".
const NAME = /^[a-z0-9][a-z0-9.-]{0,39}$/
const PROJECT = /^[a-z0-9][a-z0-9-]{0,31}$/
const MAX_BODY = 64 * 1024
const MAX_TEXT = 200 // role and status note
const MSG_COLS = 'id, sender, recipient, thread, body, created_at, delivered_at'
const AGENT_COLS = 'name, owner, project, role, human, choices, status, note, status_at, last_seen'

const optText = (v: unknown) => v == null || (typeof v === 'string' && v.length <= MAX_TEXT)
const optProject = (v: unknown) => v == null || (typeof v === 'string' && PROJECT.test(v))
const optChoices = (v: unknown) => v == null || (Array.isArray(v) && v.length <= 4 && v.every((x) => typeof x === 'string' && x.trim() && x.length <= 60))

// origin: the public URL people open (RELAY_ORIGIN), needed for sign-in. github: only for RELAY_AUTH=github.
export function createApp(db: Db, mode: AuthMode, origin = '', github?: GitHubConfig) {
  // shortcut: in-process fan-out works for one server; use Postgres LISTEN/NOTIFY when running several ECS tasks.
  const feed = new EventEmitter()
  feed.setMaxListeners(0) // one per open dashboard
  const emit = (e: FeedEvent) => feed.emit('event', e)
  const app = new Hono<Env>()
  app.use('/api/*', async (c, next) => {
    const no = fromElsewhere(mode, origin, c.req.header('origin'), c.req.header('host'))
    if (no) return c.json({ error: no }, 403)
    await next()
  })
  app.use('/api/*', bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json({ error: 'body too large' }, 413) }))
  const human = requireHuman(mode, db)
  if (mode !== 'none') accountRoutes(app, db, origin, human)
  if (mode !== 'none') adminRoutes(app, db, human)
  if (mode === 'passkey') passkeyRoutes(app, db, origin)
  if (mode === 'github') githubRoutes(app, db, origin, github!)

  app.get('/api/health', (c) => c.json({ ok: true, auth: mode }))

  // Register an agent; the token is shown once. Open mode: anyone may claim a free name.
  // With sign-in: only a machine that ran relay login (its key in Authorization), and the owner is that person.
  // In a project the handle is name.project, so every project can have its own builder.
  app.post('/api/agents', async (c) => {
    let { name, owner, role, project } = await body(c)
    if (mode !== 'none') {
      owner = await machineUser(db, c.req.header('authorization')?.replace(/^Bearer /i, ''))
      if (!owner) return c.json({ error: 'this machine is not signed in. Run: relay login <url>' }, 401)
    }
    if (typeof name !== 'string' || !NAME.test(name)) return c.json({ error: 'name: 1-40 of a-z, 0-9, "-" or ".", starting with a letter or digit' }, 400)
    if (!optText(owner) || !optText(role)) return c.json({ error: `"owner" and "role" must be text up to ${MAX_TEXT} chars` }, 400)
    if (!optProject(project)) return c.json({ error: 'project: 1-32 of a-z, 0-9 or "-"' }, 400)
    if (project) name = `${name}.${project}`
    // Nobody's agent may pass for a person who has an account here.
    if (mode !== 'none' && (await db.query('select 1 from users where name = $1', [name])).rows.length) return c.json({ error: `@${name} is taken by a person` }, 409)
    const token = secret()
    const { rows } = await db.query(
      `insert into agents (name, owner, role, token_hash, project) values ($1, $2, $3, $4, $5) on conflict do nothing returning ${AGENT_COLS}`,
      [name, owner ?? '', role || null, hash(token), project || null],
    )
    if (!rows.length) return c.json({ error: `@${name} is taken` }, 409)
    emit({ type: 'agent', agent: rows[0] })
    return c.json({ name, token }, 201)
  })

  app.get('/api/agents', human, async (c) => {
    const { rows } = await db.query(`select ${AGENT_COLS} from agents where revoked_at is null order by name`)
    return c.json(rows)
  })

  // Recent history as FeedEvents, oldest first: messages and status changes, interleaved by time.
  // The last 50 of each, plus everything from the last hour (at most 500 of each) so the dashboard can replay it.
  app.get('/api/feed', human, async (c) => {
    const [ms, ss] = await Promise.all([
      db.query(`select ${MSG_COLS} from (select *, row_number() over (order by id desc) as n from messages order by id desc limit 500) m
        where n <= 50 or created_at > now() - interval '1 hour'`),
      db.query(`select id, agent, status, note, at from (select *, row_number() over (order by id desc) as n from statuses order by id desc limit 500) s
        where n <= 50 or at > now() - interval '1 hour'`),
    ])
    const events: FeedEvent[] = [
      ...ms.rows.map((message): FeedEvent => ({ type: 'message', message })),
      ...ss.rows.map((status): FeedEvent => ({ type: 'status', status })),
    ]
    const at = (e: FeedEvent) => +new Date(e.type === 'message' ? e.message.created_at : e.type === 'status' ? e.status.at : 0)
    return c.json(events.sort((a, b) => at(a) - at(b)))
  })

  const agentAuth: MiddlewareHandler<Env> = async (c, next) => {
    const token = c.req.header('authorization')?.replace(/^Bearer /i, '')
    const { rows } = token
      ? await db.query('update agents set last_seen = now() where token_hash = $1 and revoked_at is null returning name', [hash(token)])
      : { rows: [] }
    if (!rows.length) return c.json({ error: 'missing or unknown agent token' }, 401)
    c.set('agent', rows[0].name)
    await next()
  }

  // Everything below acts as an agent.
  for (const path of ['/api/messages', '/api/inbox', '/api/peers', '/api/me']) app.use(path, agentAuth)

  // Who can I message? Same list as /api/agents, but for agents (that route is for humans).
  app.get('/api/peers', async (c) => {
    const { rows } = await db.query(`select ${AGENT_COLS} from agents where revoked_at is null order by name`)
    return c.json(rows)
  })

  // Update my role and/or status, or join a project (once: agents from before projects have none). A status change is also logged to the feed.
  app.post('/api/me', async (c) => {
    const { role, status, note, choices, project } = await body(c)
    if (status !== undefined && !STATUSES.includes(status)) return c.json({ error: `status must be one of ${STATUSES.join(', ')}` }, 400)
    if (!optText(role) || !optText(note)) return c.json({ error: `"role" and "note" must be text up to ${MAX_TEXT} chars` }, 400)
    if (!optChoices(choices)) return c.json({ error: '"choices" must be up to 4 short texts (60 chars)' }, 400)
    if (!optProject(project)) return c.json({ error: 'project: 1-32 of a-z, 0-9 or "-"' }, 400)
    const me = c.get('agent')
    if (project) await db.query('update agents set project = coalesce(project, $2) where name = $1', [me, project])
    if (role !== undefined) await db.query('update agents set role = $2 where name = $1', [me, role || null])
    if (status !== undefined) {
      await db.query('update agents set status = $2, note = $3, choices = $4, status_at = now() where name = $1', [me, status, note || null, choices?.length ? JSON.stringify(choices) : null])
      const { rows } = await db.query('insert into statuses (agent, status, note) values ($1, $2, $3) returning id, agent, status, note, at', [me, status, note || null])
      emit({ type: 'status', status: rows[0] })
    }
    const { rows } = await db.query(`select ${AGENT_COLS} from agents where name = $1`, [me])
    emit({ type: 'agent', agent: rows[0] })
    return c.json(rows[0])
  })

  // Shared by agents (/api/messages) and people on the dashboard (/api/say).
  async function send(c: Context, sender: string) {
    const { to, body: text, thread } = await body(c)
    if (typeof to !== 'string' || typeof text !== 'string' || !text) return c.json({ error: 'need "to" and "body"' }, 400)
    if (text.length > MAX_BODY) return c.json({ error: 'body too large' }, 413)
    if (!optText(thread)) return c.json({ error: `"thread" must be text up to ${MAX_TEXT} chars` }, 400)
    // A whole handle always wins, so replies go back to whoever wrote. Then @builder means the one in the sender's project,
    // then the only one there is.
    const short = to.replace(/^@/, '')
    const { rows: found } = await db.query(
      `select name, project = (select project from agents where name = $2) as mine from agents
       where revoked_at is null and (name = $1 or name = $1 || '.' || project) order by name`, [short, sender])
    const recipient = (found.find((a) => a.name === short) ?? found.find((a) => a.mine) ?? (found.length === 1 ? found[0] : undefined))?.name
    if (!recipient) return c.json({ error: found.length ? `more than one @${short}: use ${found.map((a) => `@${a.name}`).join(' or ')}` : `no agent @${short}` }, 404)
    const { rows } = await db.query(
      `insert into messages (sender, recipient, thread, body) values ($1, $2, $3, $4) returning ${MSG_COLS}`,
      [sender, recipient, thread ?? null, text],
    )
    emit({ type: 'message', message: rows[0] })
    return c.json(rows[0], 201)
  }

  app.post('/api/messages', (c) => send(c, c.get('agent')))

  // A person writes from the dashboard: they get a handle of their own (human = true) that agents can reply to.
  // Signed in: that's the signed-in name. Open mode: the name they typed (?as=), like everything else in open mode.
  app.post('/api/say', human, async (c) => {
    const name = mode === 'none' ? c.req.query('as') ?? '' : c.get('user').name
    if (!NAME.test(name)) return c.json({ error: 'pick a name first (a-z, 0-9, "-", ".")' }, 400)
    const made = await db.query(
      `insert into agents (name, owner, role, token_hash, human) values ($1, $1, 'person', $2, true) on conflict do nothing returning ${AGENT_COLS}`,
      [name, hash(secret())]) // nobody gets this token: people send through the dashboard only
    if (made.rows.length) emit({ type: 'agent', agent: made.rows[0] })
    const me = await db.query('select human, revoked_at is not null as revoked from agents where name = $1', [name])
    if (!me.rows[0].human) return c.json({ error: `@${name} is an agent's name; use another name to write as a person` }, 409)
    if (me.rows[0].revoked) return c.json({ error: `@${name} was revoked by an admin` }, 403)
    return send(c, name)
  })

  // Messages for me, oldest first. Pass ?after=<last id you saw> to get only new ones.
  // Fetching marks them delivered (the first time). ?new=1 leaves out what was delivered before.
  app.get('/api/inbox', async (c) => {
    const after = Number(c.req.query('after') ?? 0) || 0
    const { rows } = await db.query(
      `with picked as (
         select id, delivered_at is null as fresh from messages where recipient = $1 and id > $2 and (not $3 or delivered_at is null) order by id limit 100
       )
       update messages m set delivered_at = coalesce(m.delivered_at, now())
       from picked where m.id = picked.id
       returning ${MSG_COLS.split(', ').map((col) => `m.${col}`).join(', ')}, picked.fresh`,
      [c.get('agent'), after, c.req.query('new') === '1'],
    )
    rows.sort((a, b) => a.id - b.id)
    const fresh = rows.filter((r) => r.fresh)
    if (fresh.length) emit({ type: 'delivered', ids: fresh.map((r) => r.id), at: fresh[0].delivered_at })
    return c.json(rows.map(({ fresh: _, ...m }) => m))
  })

  return { app, feed, human }
}
