import type { Context, Hono, MiddlewareHandler, Next } from 'hono'
import { body, type Env } from './accounts.ts'
import type { Db } from './db.ts'

// The admin page: people, agents and open invites, and the buttons to cut someone or something off.
// Only with sign-in (passkey or github); open mode has no accounts.

export function adminRoutes(app: Hono<any>, db: Db, human: MiddlewareHandler<Env>) {
  const adminOnly = async (c: Context<Env>, next: Next) => {
    if (!c.get('user').admin) return c.json({ error: 'admins only' }, 403)
    await next()
  }
  app.use('/api/admin/*', human, adminOnly)
  const notFound = (c: Context, what: string) => c.json({ error: `${what} not found` }, 404)

  app.get('/api/admin', async (c) => {
    const [people, agents, invites] = await Promise.all([
      db.query(`select u.name, u.admin, u.github_id is not null as github, u.created_at,
          (select count(*)::int from machine_keys k where k.user_name = u.name) as machines,
          (select count(*)::int from agents a where a.owner = u.name and a.revoked_at is null) as agents,
          (select max(a.last_seen) from agents a where a.owner = u.name) as last_seen
        from users u order by u.name`),
      db.query(`select name, owner, role, status, last_seen, created_at, revoked_at,
          (select count(*)::int from messages m where m.sender = a.name or m.recipient = a.name) as messages
        from agents a order by name`),
      db.query(`select token_hash as id, admin, created_by, expires_at from invites
        where used_by is null and expires_at > now() order by expires_at`),
    ])
    return c.json({ people: people.rows, agents: agents.rows, invites: invites.rows })
  })

  // Remove a person: their sign-in, sessions and machine keys go; their agents are revoked (history stays).
  app.post('/api/admin/people/:name/remove', async (c) => {
    const name = c.req.param('name')
    if (name === c.get('user').name) return c.json({ error: "you can't remove yourself" }, 400)
    const { rows } = await db.query('delete from users where name = $1 returning name', [name])
    if (!rows.length) return notFound(c, 'person')
    await db.query('update agents set revoked_at = now() where owner = $1 and revoked_at is null', [name])
    return c.json({ ok: true })
  })

  app.post('/api/admin/people/:name/admin', async (c) => {
    const name = c.req.param('name')
    const { admin } = await body(c)
    if (typeof admin !== 'boolean') return c.json({ error: 'need "admin": true or false' }, 400)
    if (name === c.get('user').name && !admin) return c.json({ error: "you can't remove your own admin rights" }, 400)
    const { rows } = await db.query('update users set admin = $2 where name = $1 returning name', [name, admin])
    return rows.length ? c.json({ ok: true }) : notFound(c, 'person')
  })

  // Revoke: the agent's token stops working at once; it and its messages stay visible. Restore undoes it.
  app.post('/api/admin/agents/:name/revoke', async (c) => {
    const { rows } = await db.query('update agents set revoked_at = coalesce(revoked_at, now()) where name = $1 returning name', [c.req.param('name')])
    return rows.length ? c.json({ ok: true }) : notFound(c, 'agent')
  })

  app.post('/api/admin/agents/:name/restore', async (c) => {
    const { rows } = await db.query('update agents set revoked_at = null where name = $1 returning name', [c.req.param('name')])
    return rows.length ? c.json({ ok: true }) : notFound(c, 'agent')
  })

  // Delete: the agent, its status history and every message it sent or got. The name is free again.
  app.post('/api/admin/agents/:name/delete', async (c) => {
    const name = c.req.param('name')
    await db.query('delete from statuses where agent = $1', [name])
    await db.query('delete from messages where sender = $1 or recipient = $1', [name])
    const { rows } = await db.query('delete from agents where name = $1 returning name', [name])
    return rows.length ? c.json({ ok: true }) : notFound(c, 'agent')
  })

  app.post('/api/admin/invites/:id/cancel', async (c) => {
    const { rows } = await db.query('delete from invites where token_hash = $1 and used_by is null returning admin', [c.req.param('id')])
    return rows.length ? c.json({ ok: true }) : notFound(c, 'open invite')
  })
}
