import type { Context, Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { INVITE_GONE, accounts } from './accounts.ts'
import { hash } from './auth.ts'
import type { Db } from './db.ts'

// RELAY_AUTH=github: "Sign in with GitHub". GitHub users listed in RELAY_ADMINS get in as admins;
// everyone else needs an invite link the first time. Their Relay name is their GitHub login, lowercased.

export type GitHubConfig = {
  clientId: string
  clientSecret: string
  admins: string[] // GitHub logins
  fetch?: typeof fetch // tests stand in for GitHub here
}

const WEB = 'https://github.com'
const API = 'https://api.github.com'
const STATE_COOKIE = 'relay_oauth'
const STATE_PATH = '/api/auth/github'

export function githubRoutes(app: Hono<any>, db: Db, origin: string, cfg: GitHubConfig) {
  const a = accounts(db, origin)
  const get = cfg.fetch ?? fetch
  const callback = `${origin}/api/auth/github/callback`
  const admins = new Set(cfg.admins.map((l) => l.trim().toLowerCase()).filter(Boolean))
  const fail = (c: Context, error: string) => c.redirect(`/?error=${encodeURIComponent(error)}`)

  // The code GitHub hands back → who signed in. Only the public profile: no scopes asked.
  async function githubUser(code: string): Promise<{ id: number; login: string }> {
    const t = await get(`${WEB}/login/oauth/access_token`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: cfg.clientId, client_secret: cfg.clientSecret, code, redirect_uri: callback }),
    })
    const { access_token } = await t.json() as { access_token?: string }
    if (!access_token) throw new Error('no access token')
    const u = await get(`${API}/user`, { headers: { authorization: `Bearer ${access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'relay' } })
    const { id, login } = await u.json() as { id?: unknown; login?: unknown }
    if (!u.ok || typeof id !== 'number' || typeof login !== 'string') throw new Error('no GitHub user')
    return { id, login }
  }

  // Start: remember the invite (if any) and where to come back to, then go to GitHub.
  app.get('/api/auth/github', async (c) => {
    const next = c.req.query('next') ?? '/'
    const state = await a.saveChallenge(JSON.stringify({
      invite: c.req.query('invite') ?? null,
      next: /^\/(?![/\\])/.test(next) ? next : '/', // a path on this site only
    }))
    setCookie(c, STATE_COOKIE, state, { httpOnly: true, secure: a.secure, sameSite: 'Lax', path: STATE_PATH, maxAge: 600 })
    const url = new URL('/login/oauth/authorize', WEB)
    url.search = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: callback, state }).toString()
    return c.redirect(url.toString())
  })

  app.get('/api/auth/github/callback', async (c) => {
    const { state, code } = c.req.query()
    const cookie = getCookie(c, STATE_COOKIE)
    deleteCookie(c, STATE_COOKIE, { path: STATE_PATH, secure: a.secure })
    // The state must come back to the browser that started: stops someone signing you into their account.
    const saved = state && code && state === cookie ? await a.takeChallenge(state) : null
    if (!saved) return fail(c, 'Sign-in expired, try again.')
    const { invite, next } = JSON.parse(saved) as { invite: string | null; next: string }
    const gh = await githubUser(code).catch(() => null)
    if (!gh) return fail(c, 'GitHub sign-in failed, try again.')

    const name = gh.login.toLowerCase()
    // An admin from RELAY_ADMINS whose account predates GitHub sign-in (e.g. made with a passkey): link it.
    // Only for RELAY_ADMINS: anyone else with a matching GitHub name could otherwise take over an account.
    if (admins.has(name)) await db.query('update users set github_id = $2 where name = $1 and github_id is null', [name, gh.id])
    const known = await db.query('select name from users where github_id = $1', [gh.id])
    if (!known.rows.length) {
      // First time here: an admin from RELAY_ADMINS, or someone with an invite (used up now).
      const admin = admins.has(name) ? true : invite ? await a.useInvite(invite, name) : null
      if (admin === null) return fail(c, invite ? INVITE_GONE : `@${gh.login} has no access to this Relay yet. Ask an admin for an invite link.`)
      const made = await db.query('insert into users (name, admin, github_id) values ($1, $2, $3) on conflict do nothing returning name', [name, admin, gh.id])
      if (!made.rows.length) {
        if (invite) await db.query('update invites set used_by = null where token_hash = $1', [hash(invite)])
        return fail(c, `The name ${name} is already used on this Relay.`)
      }
    }
    const user = known.rows[0]?.name ?? name
    if (admins.has(name)) await db.query('update users set admin = true where name = $1', [user]) // RELAY_ADMINS always wins
    await a.startSession(c, user)
    return c.redirect(next)
  })
}
