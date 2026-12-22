import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/app.ts'
import { createInvite } from '../src/auth.ts'
import { openDb } from '../src/db.ts'

const ORIGIN = 'https://relay.example.com'

// Stands in for github.com and api.github.com: the OAuth code is the GitHub login.
const people: Record<string, number> = { GujaLomsadze: 1, nika: 2, eve: 3 }
const fakeGitHub: typeof fetch = async (url, init) => {
  const u = String(url)
  if (u === 'https://github.com/login/oauth/access_token') {
    const { code, client_secret } = JSON.parse(String(init!.body))
    assert.equal(client_secret, 'shh')
    return Response.json(code in people ? { access_token: `t-${code}` } : { error: 'bad_verification_code' })
  }
  if (u === 'https://api.github.com/user') {
    const login = String(new Headers(init!.headers).get('authorization')).replace('Bearer t-', '')
    return Response.json({ id: people[login], login })
  }
  throw new Error(`unexpected fetch ${u}`)
}

async function setup() {
  const db = await openDb()
  const { app } = createApp(db, 'github', ORIGIN,
    { clientId: 'cid', clientSecret: 'shh', admins: ['gujalomsadze'], fetch: fakeGitHub })
  const req = async (path: string, init: { cookie?: string; json?: unknown; token?: string } = {}) => {
    const res = await app.request(path, {
      method: init.json === undefined ? 'GET' : 'POST',
      headers: {
        'content-type': 'application/json',
        ...(init.cookie && { cookie: init.cookie }),
        ...(init.token && { authorization: `Bearer ${init.token}` }),
      },
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
    })
    const cookies = Object.fromEntries(res.headers.getSetCookie().map((c) => c.split(';')[0].split('=') as [string, string]))
    return { status: res.status, location: res.headers.get('location') ?? '', cookies, res }
  }
  // Click "Sign in with GitHub", approve on GitHub as <login>, come back.
  const signIn = async (login: string, query = '') => {
    const start = await req(`/api/auth/github${query}`)
    const state = new URL(start.location).searchParams.get('state')!
    const back = await req(`/api/auth/github/callback?code=${login}&state=${state}`, { cookie: `relay_oauth=${start.cookies.relay_oauth}` })
    return { ...back, session: back.cookies.relay_session ? `relay_session=${back.cookies.relay_session}` : undefined, start }
  }
  return { db, req, signIn }
}

test('an admin from RELAY_ADMINS signs in with GitHub and lands where they started', async () => {
  const { req, signIn } = await setup()
  const r = await signIn('GujaLomsadze', '?next=/device%3Fcode%3DABCD-EFGH')
  const authorize = new URL(r.start.location)
  assert.equal(authorize.origin + authorize.pathname, 'https://github.com/login/oauth/authorize')
  assert.equal(authorize.searchParams.get('redirect_uri'), `${ORIGIN}/api/auth/github/callback`)
  assert.equal(authorize.searchParams.get('scope'), null, 'asks for no scopes')
  assert.equal(r.status, 302)
  assert.equal(r.location, '/device?code=ABCD-EFGH')
  assert.deepEqual(await (await req('/api/auth/me', { cookie: r.session })).res.json(), { name: 'gujalomsadze', admin: true })
})

test('strangers get no account; an invite lets someone in once', async () => {
  const { db, req, signIn } = await setup()
  const eve = await signIn('eve')
  assert.match(decodeURIComponent(eve.location), /^\/\?error=@eve has no access/)
  assert.equal(eve.session, undefined)

  const invite = (await createInvite(db, ORIGIN)).split('/invite/')[1]
  const nika = await signIn('nika', `?invite=${invite}`)
  assert.equal(nika.location, '/')
  assert.deepEqual(await (await req('/api/auth/me', { cookie: nika.session })).res.json(), { name: 'nika', admin: false })
  assert.match(decodeURIComponent((await signIn('eve', `?invite=${invite}`)).location), /used up or expired/)
  assert.ok((await signIn('nika')).session, 'next time no invite is needed')
})

test('the state must come back to the same browser, once, and next stays on this site', async () => {
  const { req, signIn } = await setup()
  const start = await req('/api/auth/github')
  const state = new URL(start.location).searchParams.get('state')
  const noCookie = await req(`/api/auth/github/callback?code=GujaLomsadze&state=${state}`)
  assert.match(decodeURIComponent(noCookie.location), /Sign-in expired/)
  assert.equal(noCookie.cookies.relay_session, undefined)
  const ok = await req(`/api/auth/github/callback?code=GujaLomsadze&state=${state}`, { cookie: `relay_oauth=${state}` })
  assert.ok(ok.cookies.relay_session, 'same browser: signed in')
  const replay = await req(`/api/auth/github/callback?code=GujaLomsadze&state=${state}`, { cookie: `relay_oauth=${state}` })
  assert.match(decodeURIComponent(replay.location), /Sign-in expired/, 'a state works once')
  assert.equal((await signIn('GujaLomsadze', '?next=//evil.example')).location, '/')
  assert.equal((await signIn('GujaLomsadze', '?next=/%5Cevil.example')).location, '/')
})

test('a GitHub session approves relay login like a passkey session', async () => {
  const { req, signIn } = await setup()
  const { session } = await signIn('GujaLomsadze')
  const dev = await (await req('/api/device', { json: {} })).res.json()
  assert.equal((await req('/api/device/approve', { json: { code: dev.code }, cookie: session })).status, 200)
  const got = await (await req('/api/device/token', { json: { secret: dev.secret } })).res.json()
  assert.equal(got.user, 'gujalomsadze')
})

test('admin page: only admins; remove a person cuts their sessions, machines and agents', async () => {
  const { db, req, signIn } = await setup()
  const admin = (await signIn('GujaLomsadze')).session
  const invite = (await createInvite(db, ORIGIN)).split('/invite/')[1]
  const nika = (await signIn('nika', `?invite=${invite}`)).session
  assert.equal((await req('/api/admin', { cookie: nika })).status, 403)
  assert.equal((await req('/api/admin')).status, 401)

  // nika connects a machine and an agent
  const dev = await (await req('/api/device', { json: {} })).res.json()
  await req('/api/device/approve', { json: { code: dev.code }, cookie: nika })
  const { key } = await (await req('/api/device/token', { json: { secret: dev.secret } })).res.json()
  assert.equal((await app(req, '/api/agents', { name: 'nika' }, key)).status, 409, "an agent can't pass for a person")
  const agentToken = (await (await app(req, '/api/agents', { name: 'nika-bot' }, key)).json()).token

  const page = await (await req('/api/admin', { cookie: admin })).res.json()
  assert.deepEqual(page.people.map((p: any) => [p.name, p.admin, p.machines, p.agents]), [['gujalomsadze', true, 0, 0], ['nika', false, 1, 1]])
  assert.equal((await req('/api/admin/people/gujalomsadze/remove', { json: {}, cookie: admin })).status, 400, 'not yourself')
  assert.equal((await req('/api/admin/people/gujalomsadze/admin', { json: { admin: false }, cookie: admin })).status, 400)

  assert.equal((await req('/api/admin/people/nika/remove', { json: {}, cookie: admin })).status, 200)
  assert.equal((await req('/api/auth/me', { cookie: nika })).status, 401, 'session gone')
  assert.equal((await app(req, '/api/agents', { name: 'nika-bot2' }, key)).status, 401, 'machine key gone')
  assert.equal((await app(req, '/api/inbox', undefined, agentToken)).status, 401, 'agent revoked')
})

test('admin page: revoke, restore and delete agents; cancel invites; make admins', async () => {
  const { db, req, signIn } = await setup()
  const admin = (await signIn('GujaLomsadze')).session
  const dev = await (await req('/api/device', { json: {} })).res.json()
  await req('/api/device/approve', { json: { code: dev.code }, cookie: admin })
  const { key } = await (await req('/api/device/token', { json: { secret: dev.secret } })).res.json()
  const a = (await (await app(req, '/api/agents', { name: 'helper' }, key)).json()).token
  const b = (await (await app(req, '/api/agents', { name: 'builder' }, key)).json()).token
  assert.equal((await app(req, '/api/messages', { to: 'builder', body: 'hi' }, a)).status, 201)

  await req('/api/admin/agents/builder/revoke', { json: {}, cookie: admin })
  assert.equal((await app(req, '/api/inbox', undefined, b)).status, 401, 'revoked token stops working')
  assert.equal((await app(req, '/api/messages', { to: 'builder', body: 'hi' }, a)).status, 404, 'nobody can message it')
  assert.ok(!(await (await req('/api/agents', { cookie: admin })).res.json()).some((x: any) => x.name === 'builder'))
  await req('/api/admin/agents/builder/restore', { json: {}, cookie: admin })
  assert.equal((await app(req, '/api/inbox', undefined, b)).status, 200, 'restored')

  assert.equal((await req('/api/admin/agents/builder/delete', { json: {}, cookie: admin })).status, 200)
  const page = await (await req('/api/admin', { cookie: admin })).res.json()
  assert.deepEqual(page.agents.map((x: any) => [x.name, x.messages]), [['helper', 0]], 'its messages are gone too')
  assert.equal((await app(req, '/api/agents', { name: 'builder' }, key)).status, 201, 'the name is free again')

  const url = (await (await req('/api/invites', { json: { days: 1 }, cookie: admin })).res.json()).url
  const open = (await (await req('/api/admin', { cookie: admin })).res.json()).invites
  assert.equal(open.length, 1)
  assert.equal((await req(`/api/admin/invites/${open[0].id}/cancel`, { json: {}, cookie: admin })).status, 200)
  assert.match(decodeURIComponent((await signIn('nika', `?invite=${url.split('/invite/')[1]}`)).location), /used up or expired/)

  const invite = (await createInvite(db, ORIGIN)).split('/invite/')[1]
  await signIn('nika', `?invite=${invite}`)
  await req('/api/admin/people/nika/admin', { json: { admin: true }, cookie: admin })
  assert.equal((await req('/api/admin', { cookie: (await signIn('nika')).session })).status, 200, 'nika is an admin now')
})

// An agent-style call (bearer token) through the same app.
function app(req: Awaited<ReturnType<typeof setup>>['req'], path: string, json: unknown, token: string) {
  return req(path, { json, token }).then((r) => r.res)
}

test('an admin account made before GitHub sign-in is linked for RELAY_ADMINS only', async () => {
  const { db, req, signIn } = await setup()
  await db.query(`insert into users (name, admin) values ('gujalomsadze', true), ('nika', false)`)
  const guja = await signIn('GujaLomsadze')
  assert.equal(guja.location, '/', 'linked, not "name already used"')
  assert.deepEqual(await (await req('/api/auth/me', { cookie: guja.session })).res.json(), { name: 'gujalomsadze', admin: true })
  const invite = (await createInvite(db, ORIGIN)).split('/invite/')[1]
  assert.match(decodeURIComponent((await signIn('nika', `?invite=${invite}`)).location), /already used/, 'a non-admin is not linked')
})

test('signed in, people write as themselves whatever name they pass', async () => {
  const { req, signIn } = await setup()
  const { session } = await signIn('GujaLomsadze')
  assert.equal((await req('/api/say?as=someone-else', { json: { to: 'nobody', body: 'hi' } })).status, 401, 'needs sign-in')
  const dev = await (await req('/api/device', { json: {} })).res.json()
  await req('/api/device/approve', { json: { code: dev.code }, cookie: session })
  const { key } = await (await req('/api/device/token', { json: { secret: dev.secret } })).res.json()
  await app(req, '/api/agents', { name: 'builder' }, key)
  const said = await (await req('/api/say?as=someone-else', { json: { to: 'builder', body: 'go' }, cookie: session })).res.json()
  assert.equal(said.sender, 'gujalomsadze')
})
