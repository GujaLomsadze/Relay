import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { serve } from '@hono/node-server'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createApp } from '../../../apps/server/src/app.ts'
import { openDb } from '../../../apps/server/src/db.ts'
import { api } from '../src/api.ts'
import { createRelayMcp } from '../src/mcp.ts'

test('two Claude sessions talk through Relay: tools, push and inbox', async (t) => {
  const { app } = createApp(await openDb(), 'none')
  const http = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise((r) => http.once('listening', r))
  t.after(() => http.close())
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`

  async function session(name: string, role?: string) {
    const { token } = await api(url, '/api/agents', { json: { name, owner: 'guja', role } })
    let saved = 0
    const { mcp, poll } = createRelayMcp({ server: url, name, token, read: 0, onRead: (id) => { saved = id } })
    const pushed: any[] = []
    const client = new Client({ name: 'test', version: '0' })
    client.fallbackNotificationHandler = async (n) => { pushed.push(n) }
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([mcp.connect(a), client.connect(b)])
    const tool = async (name: string, args: Record<string, unknown> = {}) =>
      ((await client.callTool({ name, arguments: args })).content as any)[0].text as string
    return { client, poll, pushed, tool, saved: () => saved }
  }

  const reviewer = await session('reviewer', 'Reviews PRs')
  const qa = await session('nika-qa')

  assert.ok(reviewer.client.getServerCapabilities()?.experimental?.['claude/channel'], 'declares the channel capability')
  assert.match(reviewer.client.getInstructions() ?? '', /@reviewer\b/)

  assert.match(await reviewer.tool('send', { to: '@nika-qa', body: 'check PR #212', thread: 't1' }), /Sent #1 to @nika-qa/)

  // push: arrives as a channel event, once
  await qa.poll()
  await qa.poll()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(qa.pushed.length, 1)
  assert.equal(qa.pushed[0].method, 'notifications/claude/channel')
  assert.deepEqual(qa.pushed[0].params, { content: 'check PR #212', meta: { from: 'reviewer', message_id: '1', thread: 't1' } })

  // inbox still shows it (push may have been dropped if channels are off), then marks it read
  assert.match(await qa.tool('inbox'), /#1 from @reviewer \(thread t1\)/)
  assert.equal(qa.saved(), 1)
  assert.equal(await qa.tool('inbox'), 'No new messages.')

  assert.equal(await reviewer.tool('status', { state: 'working', note: 'PR #212' }), 'Status: working (PR #212).')
  const peers = (await qa.tool('peers')).split('\n')
  assert.equal(peers[0], '@nika-qa · ● online · idle · via guja (you)')
  assert.equal(peers[1], '@reviewer · ● online · working: PR #212 · Reviews PRs · via guja')
})
