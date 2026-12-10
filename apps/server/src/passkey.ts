import { randomInt } from 'node:crypto'
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { SESSION_COOKIE, createInvite, hash, secret, type User } from './auth.ts'
import type { Db } from './db.ts'

// RELAY_AUTH=passkey: people sign up with an invite link and sign in with a passkey (Face ID, Windows Hello, a key).
// Machines get a key through "relay login": a short code the signed-in person approves in the browser.

type Env = { Variables: { user: User } }

const USER = /^[a-z0-9-]{1,32}$/ // same rule as relay login --name
const SESSION_DAYS = 30
const DEVICE_MINUTES = 10
const MAX_PENDING_DEVICES = 100 // unauthenticated endpoint: keep the table small
const CODE_CHARS = 'BCDFGHJKLMNPQRSTVWXZ23456789' // no vowels or look-alikes

const body = (c: Context) => c.req.json().catch(() => ({}))
const userCode = () => Array.from({ length: 8 }, (_, i) => (i === 4 ? '-' : '') + CODE_CHARS[randomInt(CODE_CHARS.length)]).join('')

export function passkeyRoutes(app: Hono<any>, db: Db, origin: string, human: MiddlewareHandler<Env>) {
  const rpID = new URL(origin).hostname
  const secure = origin.startsWith('https:')

  async function saveChallenge(challenge: string) {
    await db.query('delete from challenges where expires_at < now()')
    const id = secret()
    await db.query(`insert into challenges (id, challenge, expires_at) values ($1, $2, now() + interval '5 minutes')`, [id, challenge])
    return id
  }
  // Each challenge works once.
  async function takeChallenge(id: unknown): Promise<string | null> {
    if (typeof id !== 'string') return null
    const { rows } = await db.query('delete from challenges where id = $1 and expires_at > now() returning challenge', [id])
    return rows[0]?.challenge ?? null
  }
  async function startSession(c: Context, name: string) {
    const token = secret()
    await db.query('insert into sessions (token_hash, user_name, expires_at) values ($1, $2, now() + make_interval(days => $3))',
      [hash(token), name, SESSION_DAYS])
    setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: 'Strict', path: '/', maxAge: SESSION_DAYS * 86400 })
  }
  const openInvite = async (token: unknown) => typeof token === 'string'
    && (await db.query('select 1 from invites where token_hash = $1 and used_by is null and expires_at > now()', [hash(token)])).rows.length > 0
  const gone = { error: 'this invite link is used up or expired. Ask for a new one.' }

  app.get('/api/auth/me', human, (c) => c.json(c.get('user')))

  // Sign up: an invite, a name and a new passkey.
  app.post('/api/auth/register/options', async (c) => {
    const { invite, name } = await body(c)
    if (!(await openInvite(invite))) return c.json(gone, 410)
    if (typeof name !== 'string' || !USER.test(name)) return c.json({ error: 'name: 1-32 of a-z, 0-9 or "-"' }, 400)
    if ((await db.query('select 1 from users where name = $1', [name])).rows.length) return c.json({ error: `${name} is taken` }, 409)
    const options = await generateRegistrationOptions({
      rpName: 'Relay', rpID, userName: name, attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
    })
    return c.json({ challengeId: await saveChallenge(options.challenge), options })
  })

  app.post('/api/auth/register/verify', async (c) => {
    const { invite, name, challengeId, response } = await body(c)
    const challenge = await takeChallenge(challengeId)
    if (!challenge || typeof invite !== 'string' || typeof name !== 'string' || !USER.test(name)) return c.json({ error: 'sign-up timed out, try again' }, 400)
    const v = await verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false })
      .catch(() => null)
    if (!v?.verified) return c.json({ error: 'the passkey could not be verified' }, 400)
    // Use the invite up first, so one link can never make two accounts.
    const used = await db.query('update invites set used_by = $2 where token_hash = $1 and used_by is null and expires_at > now() returning admin', [hash(invite), name])
    if (!used.rows.length) return c.json(gone, 410)
    const admin: boolean = used.rows[0].admin
    const made = await db.query('insert into users (name, admin) values ($1, $2) on conflict do nothing returning name', [name, admin])
    if (!made.rows.length) {
      await db.query('update invites set used_by = null where token_hash = $1', [hash(invite)])
      return c.json({ error: `${name} is taken` }, 409)
    }
    const { id, publicKey, counter, transports } = v.registrationInfo.credential
    await db.query('insert into passkeys (id, user_name, public_key, counter, transports) values ($1, $2, $3, $4, $5)',
      [id, name, Buffer.from(publicKey), counter, transports?.join(',') ?? null])
    await startSession(c, name)
    return c.json({ name, admin }, 201)
  })

  // Sign in: the browser offers the passkeys it has for this site; no name needed.
  app.post('/api/auth/login/options', async (c) => {
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred' })
    return c.json({ challengeId: await saveChallenge(options.challenge), options })
  })

  app.post('/api/auth/login/verify', async (c) => {
    const { challengeId, response } = await body(c)
    const challenge = await takeChallenge(challengeId)
    if (!challenge || typeof response?.id !== 'string') return c.json({ error: 'sign-in timed out, try again' }, 400)
    const { rows } = await db.query('select id, user_name, public_key, counter, transports from passkeys where id = $1', [response.id])
    const pk = rows[0]
    if (!pk) return c.json({ error: 'unknown passkey (made for another Relay, or its account is gone)' }, 401)
    const v = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false,
      credential: { id: pk.id, publicKey: new Uint8Array(pk.public_key), counter: Number(pk.counter), transports: pk.transports?.split(',') },
    }).catch(() => null)
    if (!v?.verified) return c.json({ error: 'the passkey could not be verified' }, 401)
    await db.query('update passkeys set counter = $2 where id = $1', [pk.id, v.authenticationInfo.newCounter])
    await startSession(c, pk.user_name)
    const user = await db.query('select name, admin from users where name = $1', [pk.user_name])
    return c.json(user.rows[0])
  })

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
