import { createHash, randomBytes } from 'node:crypto'
import type { MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import type { Db } from './db.ts'

// The one place that knows how humans sign in to the dashboard.
// Routes only ever use requireHuman; sign-in itself lives in passkey.ts / github.ts, shared parts in accounts.ts.
// Agents never use this: they always authenticate with their own bearer token (see app.ts).
export type AuthMode = 'none' | 'passkey' | 'github'
export type User = { name: string; admin: boolean }

export function authMode(value = process.env.RELAY_AUTH ?? 'none'): AuthMode {
  if (value !== 'none' && value !== 'passkey' && value !== 'github') throw new Error(`RELAY_AUTH=${value} is not supported (use none, passkey or github)`)
  return value
}

export const hash = (secret: string) => createHash('sha256').update(secret).digest('hex')
export const secret = () => randomBytes(24).toString('base64url')
export const SESSION_COOKIE = 'relay_session'

// The signed-in person behind a session cookie, or null.
export async function sessionUser(db: Db, token: string | undefined): Promise<User | null> {
  if (!token) return null
  const { rows } = await db.query(
    `select u.name, u.admin from sessions s join users u on u.name = s.user_name
     where s.token_hash = $1 and s.expires_at > now()`, [hash(token)])
  return rows[0] ?? null
}

export function requireHuman(mode: AuthMode, db: Db): MiddlewareHandler<{ Variables: { user: User } }> {
  // mode "none": the network is the protection, everyone who can reach us is welcome.
  if (mode === 'none') return async (_c, next) => { await next() }
  return async (c, next) => {
    const user = await sessionUser(db, getCookie(c, SESSION_COOKIE))
    if (!user) return c.json({ error: 'sign in first' }, 401)
    c.set('user', user)
    await next()
  }
}

// A one-time sign-up link. Used for the first admin, "relay invite" recovery and invites from the dashboard.
export async function createInvite(db: Db, origin: string, opts: { admin?: boolean; days?: number; by?: string } = {}) {
  const token = secret()
  await db.query(
    `insert into invites (token_hash, admin, created_by, expires_at) values ($1, $2, $3, now() + make_interval(days => $4))`,
    [hash(token), !!opts.admin, opts.by ?? null, opts.days ?? 1])
  return `${origin}/invite/${token}`
}

// Open mode must not face the internet by accident.
export function isPrivateHost(host: string): boolean {
  if (host === 'localhost' || host === '::1') return true
  const p = host.split('.').map(Number)
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  return p[0] === 127 || p[0] === 10
    || (p[0] === 192 && p[1] === 168)
    || (p[0] === 172 && p[1] >= 16 && p[1] <= 31)
    || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) // Tailscale / CGNAT
}
