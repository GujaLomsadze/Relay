import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('an agent the server lost is registered again under the same handle; a removed one is not', async (t) => {
  const asked: any[] = []
  const web = createServer(async (req, res) => {
    let text = ''
    for await (const part of req) text += part
    const json = text ? JSON.parse(text) : {}, token = req.headers.authorization?.slice(7)
    const reply = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)) }
    if (req.url === '/api/agents') {
      asked.push([json.name, json.project, token])
      if (json.name === 'blocked') return reply(409, { error: '@blocked is taken' })
      return reply(201, { name: json.project ? `${json.name}.${json.project}` : json.name, token: 'new' })
    }
    if (token !== 'new') return reply(401, { error: 'missing or unknown agent token' })
    reply(200, req.url === '/api/me' ? {} : [])
  }).listen(0, '127.0.0.1')
  t.after(() => web.close())
  await new Promise((r) => web.once('listening', r))
  const file = join(mkdtempSync(join(tmpdir(), 'relay-')), 'config.json')
  const old = { token: 'old', read: 9 }
  writeFileSync(file, JSON.stringify({ server: `http://127.0.0.1:${(web.address() as AddressInfo).port}`, owner: 'guja', key: 'machine', agents: { builder: old, 'api.shop': { ...old, project: 'shop' }, blocked: old } }))
  const relay = (...args: string[]) => new Promise<{ code: number; err: string }>((done) =>
    execFile(process.execPath, [fileURLToPath(new URL('../src/main.ts', import.meta.url)), ...args], { env: { ...process.env, RELAY_CONFIG: file } }, (e, _out, err) => done({ code: e ? 1 : 0, err })))
  const saved = () => JSON.parse(readFileSync(file, 'utf8')).agents

  assert.match((await relay('peers')).err, /no longer knows/)
  const first = await relay('inbox', '--as', 'builder')
  assert.equal(first.code, 0, first.err)
  assert.match(first.err, /registered again/)
  assert.equal((await relay('inbox', '--as', 'builder')).err, '', 'only once')
  assert.equal((await relay('inbox', '--as', 'api.shop')).code, 0)
  assert.deepEqual([saved().builder.token, saved().builder.read, saved()['api.shop']], ['new', 0, { token: 'new', read: 0, project: 'shop' }])
  const { builder, ...rest } = saved()
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), agents: { blocked: rest.blocked, builder } }))
  assert.equal((await relay('peers')).code, 0, 'peers works while one agent is known')
  const blocked = await relay('inbox', '--as', 'blocked')
  assert.equal(blocked.code, 1)
  assert.match(blocked.err, /taken/)
  assert.equal(saved().blocked.token, 'old')
  assert.deepEqual(asked, [['builder', undefined, 'machine'], ['api', 'shop', 'machine'], ['blocked', undefined, 'machine']])
})
