import { existsSync } from 'node:fs'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { createNodeWebSocket } from '@hono/node-ws'
import { getCookie } from 'hono/cookie'
import { secureHeaders } from 'hono/secure-headers'
import { SESSION_COOKIE, authMode, createInvite, isPrivateHost, sessionUser } from './auth.ts'
import { createApp } from './app.ts'
import { openDb } from './db.ts'

const mode = authMode()
const host = process.env.RELAY_HOST ?? '127.0.0.1'
const port = Number(process.env.PORT ?? 7788)

if (mode === 'none' && !isPrivateHost(host) && process.env.RELAY_I_KNOW !== '1') {
  console.error(`Refusing to start: open mode (RELAY_AUTH=none) on ${host} could be reachable from the internet.
Bind to a private address (RELAY_HOST=127.0.0.1 / LAN / Tailscale IP), or set RELAY_I_KNOW=1 if a firewall already protects it.`)
  process.exit(1)
}

// The public URL people open, e.g. https://relay.example.com. Passkeys are bound to it.
const origin = (process.env.RELAY_ORIGIN ?? '').replace(/\/+$/, '')
if (mode !== 'none' && !/^https?:\/\/[^/]+$/.test(origin)) {
  console.error(`RELAY_AUTH=${mode} needs RELAY_ORIGIN, the URL people open, e.g. RELAY_ORIGIN=https://relay.example.com`)
  process.exit(1)
}
const github = {
  clientId: process.env.GITHUB_CLIENT_ID ?? '',
  clientSecret: process.env.GITHUB_CLIENT_SECRET ?? '',
  admins: (process.env.RELAY_ADMINS ?? '').split(',').filter((l) => l.trim()),
}
if (mode === 'github' && (!github.clientId || !github.clientSecret)) {
  console.error(`RELAY_AUTH=github needs GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET from a GitHub OAuth app
whose callback URL is ${origin}/api/auth/github/callback (see docs/DEPLOY.md)`)
  process.exit(1)
}

const db = await openDb(process.env.DATABASE_URL ?? './data/pg')
const { app, feed, human } = createApp(db, mode, origin, github)

// Nobody has signed up yet (and no RELAY_ADMINS for GitHub): print a fresh one-time link for the first admin.
const adminsByName = mode === 'github' && github.admins.length > 0
if (mode !== 'none' && !adminsByName && !(await db.query('select 1 from users limit 1')).rows.length) {
  console.log(`\nNo accounts yet. Create the first admin (link works once, for 1 day):\n  ${await createInvite(db, origin, { admin: true })}\n`)
}
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app })

// Live feed for the dashboard: every FeedEvent as one JSON text frame.
app.get('/api/live', human, upgradeWebSocket((c) => {
  let off = () => {}
  const session = getCookie(c, SESSION_COOKIE)
  return {
    onOpen(_evt, ws) {
      const send = (e: unknown) => ws.send(JSON.stringify(e))
      feed.on('event', send)
      // Signed out, removed or expired: stop showing them what is said.
      const check = mode === 'none' ? undefined : setInterval(() => {
        sessionUser(db, session).then((user) => { if (!user) ws.close() }, () => {}) // database away: ask again next time
      }, 30_000)
      off = () => { feed.off('event', send); clearInterval(check) }
    },
    onClose: () => off(),
  }
}))

app.all('/api/*', (c) => c.json({ error: 'no such route' }, 404))

// Built dashboard (npm run build), served from the same origin.
const web = fileURLToPath(new URL('../../web/dist', import.meta.url))
if (existsSync(web)) {
  const root = relative(process.cwd(), web)
  app.use('/*', secureHeaders({ xFrameOptions: 'DENY', strictTransportSecurity: false })) // HTTPS is the proxy's business
  app.use('/*', serveStatic({ root }))
  app.get('*', serveStatic({ root, path: 'index.html' }))
}

const server = serve({ fetch: app.fetch, hostname: host, port }, () =>
  console.log(`relay listening on http://${host}:${port}  (auth: ${mode})`))
injectWebSocket(server)

// docker stop and Ctrl-C: node ignores SIGTERM as a container's first process, which would cost ten seconds on every update.
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => { db.close().finally(() => process.exit(0)) })
