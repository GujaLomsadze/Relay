import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildNodes, layout, linkEnds, linkKey, merge, snapshot, type Agent, type Item } from '../src/model.ts'

const now = Date.parse('2026-12-22T12:00:00Z')
const iso = (min: number) => new Date(now + min * 60_000).toISOString()
const agent = (name: string, owner: string, more: Partial<Agent> = {}): Agent =>
  ({ name, owner, role: null, status: 'idle', note: null, status_at: null, last_seen: iso(0), ...more })
const table = (...list: Agent[]) => Object.fromEntries(list.map((a) => [a.name, a]))
const msg = (id: number, sender: string, recipient: string, min: number, delivered: number | null): Item =>
  ({ kind: 'message', m: { id, sender, recipient, thread: null, body: 'hi', created_at: iso(min), delivered_at: delivered === null ? null : iso(delivered) } })

test('live shows current statuses, replay shows them as they were', () => {
  const agents = table(agent('a', 'guja', { status: 'done' }), agent('b', 'guja'), agent('guja', 'guja', { human: true }))
  const items: Item[] = [
    { kind: 'status', s: { id: 1, agent: 'a', status: 'working', note: 'x', at: iso(-30) } },
    msg(1, 'a', 'b', -20, -10), msg(2, 'b', 'a', -5, null), msg(3, 'a', 'guja', -4, null),
  ]
  const live = snapshot(agents, items, null)
  assert.equal(live.status.a.status, 'done')
  assert.deepEqual(live.waiting, { a: 1 }, 'messages to people never count as waiting')
  assert.equal(live.links.find((l) => l.key === linkKey('b', 'a'))?.n, 2, 'both directions share one cable')

  const then = snapshot(agents, items, now - 15 * 60_000)
  assert.equal(then.status.a.status, 'working')
  assert.deepEqual(then.waiting, { b: 1 }, 'delivered later, so still waiting at that moment')
  assert.equal(snapshot(agents, items, now - 40 * 60_000).status.a.status, 'idle')
})

test('merge keeps the newer copy and time order', () => {
  const list = merge([msg(2, 'a', 'b', -1, null), msg(1, 'a', 'b', -2, null)], [msg(2, 'a', 'b', -1, 0)])
  assert.deepEqual(list.map((i) => i.kind === 'message' && [i.m.id, !!i.m.delivered_at]), [[1, false], [2, true]])
})

test('nodes: people around their agents, stale agents hidden, name clashes kept apart', () => {
  const agents = table(agent('a', 'guja'), agent('old', 'guja', { last_seen: iso(-3000) }), agent('nika', 'nika'), agent('x', 'Odd|Name'), agent('free', ''))
  const { nodes, hidden } = buildNodes(agents, 'guja', now, false)
  assert.equal(hidden, 1)
  assert.deepEqual(nodes.map((n) => n.id).sort(), ['a', 'free', 'guja', 'nika', 'x', '~Odd|Name', '~nika'])
  assert.equal(linkEnds('~Odd|Name'), null)
  assert.deepEqual(linkEnds('a|b'), ['a', 'b'])
  assert.equal(buildNodes(agents, 'guja', now, true).hidden, 0)
})

test('layout: every node inside the stage and none on top of another, from phone to wide', () => {
  const crowd = (sizes: number[]) => buildNodes(table(...sizes.flatMap((k, g) => Array.from({ length: k }, (_, i) => agent(`g${g}-${i}`, `p${g}`)))), 'p0', now, false).nodes
  for (const sizes of [[0], [1], [2], [5, 2, 3, 2], [12, 1], [30], [4, 4, 4, 4, 4, 4, 4, 4]]) {
    for (const [W, H] of [[340, 520], [700, 560], [1060, 640], [1900, 1000]]) {
      const nodes = crowd(sizes), { pos, height } = layout(nodes, 'p0', W, H), where = `${sizes} at ${W}x${H}`
      assert.equal(Object.keys(pos).length, nodes.length)
      const pts = Object.values(pos)
      for (const p of pts) assert.ok(p.x >= 40 && p.x <= W - 40 && p.y >= 30 && p.y <= height - 40, `${where}: outside ${JSON.stringify(p)}`)
      pts.forEach((p, i) => pts.slice(i + 1).forEach((q) =>
        assert.ok(Math.abs(p.x - q.x) >= 70 || Math.abs(p.y - q.y) >= 74, `${where}: overlap ${JSON.stringify([p, q])}`)))
    }
  }
})
