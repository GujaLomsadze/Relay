import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp, type FeedEvent } from '../src/app.ts'
import { fromElsewhere, isPrivateHost } from '../src/auth.ts'
import { openDb } from '../src/db.ts'

async function setup() {
  const db = await openDb()
  const { app, feed } = createApp(db, 'none')
  const call = (path: string, init: { method?: string; token?: string; json?: unknown } = {}) =>
    app.request(path, {
      method: init.method ?? (init.json ? 'POST' : 'GET'),
      headers: { 'content-type': 'application/json', ...(init.token && { authorization: `Bearer ${init.token}` }) },
      body: init.json ? JSON.stringify(init.json) : undefined,
    })
  const register = async (name: string) => (await (await call('/api/agents', { json: { name } })).json()).token as string
  return { call, register, feed, db }
}

test('two agents exchange a message; delivery and the feed see it', async () => {
  const { call, register, feed } = await setup()
  const a = await register('reviewer')
  const b = await register('nika-qa')
  const seen: FeedEvent[] = []
  feed.on('event', (e) => seen.push(e))

  const sent = await call('/api/messages', { token: a, json: { to: '@nika-qa', body: 'check PR #212' } })
  assert.equal(sent.status, 201)
  assert.equal((await sent.json()).delivered_at, null)

  const inbox = await (await call('/api/inbox', { token: b })).json()
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].sender, 'reviewer')
  assert.ok(inbox[0].delivered_at, 'fetching marks it delivered')
  assert.equal('fresh' in inbox[0], false)

  const after = await (await call(`/api/inbox?after=${inbox[0].id}`, { token: b })).json()
  assert.equal(after.length, 0)
  assert.deepEqual(seen.map((e) => e.type), ['message', 'delivered'])

  // fetching again does not re-announce delivery
  await call('/api/inbox', { token: b })
  assert.equal(seen.filter((e) => e.type === 'delivered').length, 1)

  const history = await (await call('/api/feed')).json()
  assert.equal(history.length, 1)
  assert.equal(history[0].type, 'message')
  assert.ok(history[0].message.delivered_at)
})

test('agents set a role and a status; status changes land in the feed', async () => {
  const { call, register, feed } = await setup()
  const res = await call('/api/agents', { json: { name: 'reviewer', owner: 'guja', role: 'Reviews PRs' } })
  const { token } = await res.json()
  const seen: FeedEvent[] = []
  feed.on('event', (e) => seen.push(e))

  const me = await (await call('/api/me', { token, json: { status: 'working', note: 'PR #212' } })).json()
  assert.equal(me.status, 'working')
  assert.equal(me.note, 'PR #212')
  assert.equal(me.role, 'Reviews PRs')
  assert.equal(me.owner, 'guja')
  assert.deepEqual(seen.map((e) => e.type), ['status', 'agent'])

  assert.equal((await (await call('/api/me', { token, json: { role: 'Security reviewer' } })).json()).role, 'Security reviewer')
  assert.equal((await call('/api/me', { token, json: { status: 'sleeping' } })).status, 400)
  assert.equal((await call('/api/me', { token, json: { note: 'x'.repeat(201), status: 'done' } })).status, 400)

  await register('builder')
  const agents = await (await call('/api/agents')).json()
  assert.deepEqual(agents.map((a: any) => [a.name, a.status]), [['builder', 'idle'], ['reviewer', 'working']])

  const history = await (await call('/api/feed')).json()
  assert.deepEqual(history.map((e: any) => [e.type, e.status?.status]), [['status', 'working']])
})

test('the feed holds the whole last hour, and at least the last 50', async () => {
  const { call, register, db } = await setup()
  await register('a')
  const add = (n: number, age: string) => db.query(
    `insert into messages (sender, recipient, body, created_at) select 'a', 'a', 'hi', now() - $1::interval from generate_series(1, ${n})`, [age])
  const count = async () => (await (await call('/api/feed')).json()).length
  await add(70, '2 hours')
  assert.equal(await count(), 50)
  await add(80, '30 minutes')
  assert.equal(await count(), 80)
})

test('rejects bad names, taken names, missing tokens and unknown recipients', async () => {
  const { call, register } = await setup()
  for (const name of ['Upper', '-dash', '.dot', 'a b', 'x'.repeat(41)]) {
    assert.equal((await call('/api/agents', { json: { name } })).status, 400, name)
  }
  const a = await register('reviewer')
  assert.equal((await call('/api/agents', { json: { name: 'reviewer' } })).status, 409)
  assert.equal((await call('/api/inbox')).status, 401)
  assert.equal((await call('/api/inbox', { token: 'nope' })).status, 401)
  assert.equal((await call('/api/me', { json: { status: 'done' } })).status, 401)
  assert.equal((await call('/api/messages', { token: a, json: { to: 'ghost', body: 'hi' } })).status, 404)
  assert.equal((await call('/api/messages', { token: a, json: { to: 'reviewer' } })).status, 400)
})

test('open mode only binds to private hosts', () => {
  for (const h of ['127.0.0.1', 'localhost', '10.1.2.3', '192.168.0.5', '172.20.0.1', '100.101.1.1']) assert.ok(isPrivateHost(h), h)
  for (const h of ['0.0.0.0', '8.8.8.8', '172.32.0.1', 'relay.example.com']) assert.ok(!isPrivateHost(h), h)
})

test('embedded database creates missing parent folders', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'relay-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = await openDb(join(dir, 'a', 'b', 'pg'))
  assert.deepEqual((await db.query('select 1 as one')).rows, [{ one: 1 }])
})

test('a person writes to an agent from the dashboard; the agent can answer them', async () => {
  const { call, register } = await setup()
  const builder = await register('builder')
  const said = await call('/api/say?as=guja', { json: { to: '@builder', body: 'yes, go ahead' } })
  assert.equal(said.status, 201)
  const inbox = await (await call('/api/inbox', { token: builder })).json()
  assert.deepEqual(inbox.map((m: any) => [m.sender, m.body]), [['guja', 'yes, go ahead']])
  const peers = await (await call('/api/peers', { token: builder })).json()
  assert.equal(peers.find((p: any) => p.name === 'guja').human, true)
  assert.equal((await call('/api/messages', { token: builder, json: { to: 'guja', body: 'done' } })).status, 201, 'agents can reply')
  assert.equal((await call('/api/say?as=builder', { json: { to: 'guja', body: 'hi' } })).status, 409, "can't write as an agent")
  assert.equal((await call('/api/say', { json: { to: 'builder', body: 'hi' } })).status, 400, 'needs a name')
})

test('every project has its own builder; short names stay in the project, whole handles always win', async () => {
  const { call } = await setup()
  const join = async (name: string, project?: string) => (await call('/api/agents', { json: { name, project } })).json()
  const mine = await join('builder', 'invoices'), web = await join('builder', 'website')
  const reviewer = await join('reviewer', 'invoices'), helper = await join('helper')
  assert.deepEqual([mine.name, web.name, helper.name], ['builder.invoices', 'builder.website', 'helper'])
  const to = async (token: string, to: string) => { const r = await (await call('/api/messages', { token, json: { to, body: 'hi' } })).json(); return r.recipient ?? r.error }
  assert.equal(await to(reviewer.token, '@builder'), 'builder.invoices')
  assert.equal(await to(reviewer.token, 'builder.website'), 'builder.website')
  assert.equal(await to(helper.token, 'reviewer'), 'reviewer.invoices', 'the only one there is')
  assert.match(await to(helper.token, 'builder'), /more than one @builder: use @builder.invoices or @builder.website/)
  const plain = await join('builder')
  assert.equal(plain.name, 'builder')
  assert.equal(await to(reviewer.token, 'builder'), 'builder', 'so a reply reaches whoever wrote')
  assert.equal((await call('/api/agents', { json: { name: 'x', project: 'Not Ok' } })).status, 400)

  // an agent from before projects joins one, once
  assert.equal((await (await call('/api/me', { token: helper.token, json: { project: 'invoices' } })).json()).project, 'invoices')
  assert.equal((await (await call('/api/me', { token: helper.token, json: { project: 'website' } })).json()).project, 'invoices')
})

test('a stuck agent offers answers to pick from; the next status clears them', async () => {
  const { call, register } = await setup()
  const token = await register('infra')
  const me = async (json: object) => (await call('/api/me', { token, json }))
  assert.deepEqual((await (await me({ status: 'needs_you', note: 'OK to ship?', choices: ['Ship it', 'Hold off'] })).json()).choices, ['Ship it', 'Hold off'])
  assert.equal((await (await me({ status: 'working' })).json()).choices, null)
  assert.equal((await me({ status: 'needs_you', choices: ['a', 'b', 'c', 'd', 'e'] })).status, 400)
  assert.equal((await me({ status: 'needs_you', choices: 'Ship it' })).status, 400)
})

test('other websites in the same browser can neither read nor write', async () => {
  const site = 'https://relay.example.com'
  const no = (mode: 'none' | 'github', from: string | undefined, host: string, origin = mode === 'none' ? '' : site) => !!fromElsewhere(mode, origin, from, host)
  assert.ok(no('none', 'https://evil.example', '127.0.0.1:7788'))
  assert.ok(no('none', 'null', '127.0.0.1:7788'))
  assert.ok(no('none', 'http://localhost:3000', 'localhost:7788'), 'another local app')
  assert.ok(no('none', 'http://evil.example:7788', 'evil.example:7788'), 'its domain pointed at this machine')
  assert.ok(no('none', undefined, 'evil.example'), 'the same, reading')
  for (const h of ['127.0.0.1:7788', 'localhost:5173', '[::1]:7788', 'myserver:7788', 'box.tail1234.ts.net', 'nas.local']) assert.ok(!no('none', `http://${h}`, h), h)
  assert.ok(!no('none', undefined, 'localhost:7788'), 'agents and scripts')
  assert.ok(!no('none', site, 'relay.example.com', site))
  assert.ok(no('github', 'https://evil.example', 'relay.example.com'))
  assert.ok(!no('github', site, '127.0.0.1:7788'), 'a proxy may rewrite Host')
  assert.ok(!no('github', undefined, 'relay.example.com'))

  const { app } = createApp(await openDb(), 'none')
  assert.equal((await app.request('/api/say?as=guja', { method: 'POST', headers: { origin: 'https://evil.example', host: '127.0.0.1' }, body: '{}' })).status, 403)
})

test('odd and oversized bodies are refused, not a crash', async () => {
  const { app } = createApp(await openDb(), 'none')
  const send = (body: string) => app.request('/api/agents', { method: 'POST', body, headers: { 'content-length': String(body.length) } })
  assert.equal((await send('null')).status, 400)
  assert.equal((await send('x'.repeat(600_000))).status, 413)
})

test('?new=1 gives each message once; the plain inbox still has it', async () => {
  const { call, register } = await setup()
  const a = await register('a'), b = await register('b')
  await call('/api/messages', { token: a, json: { to: 'b', body: 'deploy?' } })
  const count = async (q: string) => (await (await call(`/api/inbox${q}`, { token: b })).json()).length
  assert.deepEqual([await count('?new=1'), await count('?new=1'), await count('')], [1, 0, 1])
})
