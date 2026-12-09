import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp, type FeedEvent } from '../src/app.ts'
import { isPrivateHost } from '../src/auth.ts'
import { openDb } from '../src/db.ts'

async function setup() {
  const { app, feed } = createApp(await openDb(), 'none')
  const call = (path: string, init: { method?: string; token?: string; json?: unknown } = {}) =>
    app.request(path, {
      method: init.method ?? (init.json ? 'POST' : 'GET'),
      headers: { 'content-type': 'application/json', ...(init.token && { authorization: `Bearer ${init.token}` }) },
      body: init.json ? JSON.stringify(init.json) : undefined,
    })
  const register = async (name: string) => (await (await call('/api/agents', { json: { name } })).json()).token as string
  return { call, register, feed }
}

test('two agents exchange a message and the feed sees it', async () => {
  const { call, register, feed } = await setup()
  const a = await register('guja.reviewer')
  const b = await register('nika.qa')
  const seen: FeedEvent[] = []
  feed.on('event', (e) => seen.push(e))

  const sent = await call('/api/messages', { token: a, json: { to: '@nika.qa', body: 'check PR #212' } })
  assert.equal(sent.status, 201)

  const inbox = await (await call('/api/inbox', { token: b })).json()
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].sender, 'guja.reviewer')
  assert.equal(inbox[0].body, 'check PR #212')

  const after = await (await call(`/api/inbox?after=${inbox[0].id}`, { token: b })).json()
  assert.equal(after.length, 0)
  assert.equal(seen[0].type, 'message')

  const feedRows = await (await call('/api/feed')).json()
  assert.equal(feedRows.length, 1)
})

test('rejects bad names, taken names, missing tokens and unknown recipients', async () => {
  const { call, register } = await setup()
  assert.equal((await call('/api/agents', { json: { name: 'NoDot' } })).status, 400)
  const a = await register('guja.reviewer')
  assert.equal((await call('/api/agents', { json: { name: 'guja.reviewer' } })).status, 409)
  assert.equal((await call('/api/inbox')).status, 401)
  assert.equal((await call('/api/inbox', { token: 'nope' })).status, 401)
  assert.equal((await call('/api/messages', { token: a, json: { to: 'ghost.x', body: 'hi' } })).status, 404)
  assert.equal((await call('/api/messages', { token: a, json: { to: 'guja.reviewer' } })).status, 400)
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
