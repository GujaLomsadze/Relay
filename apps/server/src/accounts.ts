import { randomInt } from 'node:crypto'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { SESSION_COOKIE, createInvite, hash, secret, type User } from './auth.ts'
import type { Db } from './db.ts'

// What every sign-in mode (passkey, github) shares: sessions, invites, sign-out,
// and "relay login": a short code the signed-in person approves in the browser, then a key for that machine.

export type Env = { Variables: { user: User } }

const SESSION_DAYS = 30
const DEVICE_MINUTES = 10
const MAX_PENDING_DEVICES = 100 // unauthenticated endpoint: keep the table small
const CODE_CHARS = 'BCDFGHJKLMNPQRSTVWXZ23456789' // no vowels or look-alikes

// The JSON body, or {} when there is none (or it isn't an object).
export const body = async (c: Context): Promise<any> => (await c.req.json().catch(() => null)) ?? {}
const userCode = () => Array.from({ length: 8 }, (_, i) => (i === 4 ? '-' : '') + CODE_CHARS[randomInt(CODE_CHARS.length)]).join('')

export function accounts(db: Db, origin: string) {
  const secure = origin.startsWith('https:')
  return {
    secure,
    // Short-lived one-time values: WebAuthn challenges, OAuth states.
    async saveChallenge(value: string, id = secret()) {
      await db.query('delete from challenges where expires_at < now()')
      await db.query(`insert into challenges (id, challenge, expires_at) values ($1, $2, now() + interval '10 minutes')`, [id, value])
      return id
    },
    async takeChallenge(id: unknown): Promise<string | null> {
      if (typeof id !== 'string') return null
      const { rows } = await db.query('delete from challenges where id = $1 and expires_at > now() returning challenge', [id])
      return rows[0]?.challenge ?? null
    },
    async startSession(c: Context, name: string) {
      const token = secret()
      await db.query('delete from sessions where expires_at < now()')
      await db.query('insert into sessions (token_hash, user_name, expires_at) values ($1, $2, now() + make_interval(days => $3))',
        [hash(token), name, SESSION_DAYS])
      setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: 'Strict', path: '/', maxAge: SESSION_DAYS * 86400 })
    },
    async openInvite(token: unknown) {
      return typeof token === 'string'
        && (await db.query('select 1 from invites where token_hash = $1 and used_by is null and expires_at > now()', [hash(token)])).rows.length > 0
    },
    // Uses the invite up; returns whether it makes an admin, or null if it was used or expired.
    async useInvite(token: string, by: string): Promise<boolean | null> {
      const { rows } = await db.query(
        'update invites set used_by = $2 where token_hash = $1 and used_by is null and expires_at > now() returning admin', [hash(token), by])
      return rows.length ? rows[0].admin : null
    },
  }
}

export const INVITE_GONE = 'this invite link is used up or expired. Ask for a new one.'

export function accountRoutes(app: Hono<any>, db: Db, origin: string, human: MiddlewareHandler<Env>) {
  const { secure } = accounts(db, origin)

  app.get('/api/auth/me', human, (c) => c.json(c.get('user')))

  app.post('/api/auth/logout', async (c) => {
    const token = getCookie(c, SESSION_COOKIE)
    if (token) await db.query('delete from sessions where token_hash = $1', [hash(token)])
    deleteCookie(c, SESSION_COOKIE, { path: '/', secure })
    return c.json({ ok: true })
  })

  // Admins invite people: a one-time link, valid for 1 or 7 days.
  app.post('/api/invites', human, async (c) => {
    const me = c.get('user')
    if (!me.admin) return c.json({ error: 'only admins can invite' }, 403)
    const { days, admin } = await body(c)
    if (days !== 1 && days !== 7) return c.json({ error: 'days must be 1 or 7' }, 400)
    return c.json({ url: await createInvite(db, origin, { days, admin: admin === true, by: me.name }) }, 201)
  })

  // relay login, step 1: the machine asks for a code and shows it with a link.
  app.post('/api/device', async (c) => {
    await db.query('delete from devices where expires_at < now()')
    const { rows } = await db.query('select count(*)::int as n from devices')
    if (rows[0].n >= MAX_PENDING_DEVICES) return c.json({ error: 'too many logins waiting, try again in a few minutes' }, 429)
    const code = userCode()
    const s = secret()
    await db.query('insert into devices (code, secret_hash, expires_at) values ($1, $2, now() + make_interval(mins => $3))', [code, hash(s), DEVICE_MINUTES])
    return c.json({ code, secret: s, url: `${origin}/device?code=${code}`, expires_in: DEVICE_MINUTES * 60 }, 201)
  })

  // Step 2: the signed-in person approves the code in the dashboard.
  app.post('/api/device/approve', human, async (c) => {
    const { code } = await body(c)
    const { rows } = await db.query(
      'update devices set user_name = $2 where code = $1 and user_name is null and expires_at > now() returning code',
      [String(code ?? '').trim().toUpperCase(), c.get('user').name])
    if (!rows.length) return c.json({ error: 'code not found or expired. Run relay login again.' }, 404)
    return c.json({ ok: true })
  })

  // Step 3: the machine polls until approved, then gets its key, once.
  app.post('/api/device/token', async (c) => {
    const { secret: s } = await body(c)
    if (typeof s !== 'string') return c.json({ error: 'need "secret"' }, 400)
    const { rows } = await db.query('select user_name, expires_at > now() as live from devices where secret_hash = $1', [hash(s)])
    if (!rows[0]?.live) return c.json({ error: 'login expired. Run relay login again.' }, 410)
    if (!rows[0].user_name) return c.json({ pending: true })
    const taken = await db.query('delete from devices where secret_hash = $1 returning user_name', [hash(s)])
    if (!taken.rows.length) return c.json({ error: 'login expired. Run relay login again.' }, 410)
    const key = secret()
    await db.query('insert into machine_keys (key_hash, user_name) values ($1, $2)', [hash(key), taken.rows[0].user_name])
    return c.json({ key, user: taken.rows[0].user_name })
  })
}

// Who a machine key belongs to (relay login stores it), or null.
export async function machineUser(db: Db, key: string | undefined): Promise<string | null> {
  if (!key) return null
  const { rows } = await db.query('select user_name from machine_keys where key_hash = $1', [hash(key)])
  return rows[0]?.user_name ?? null
}
