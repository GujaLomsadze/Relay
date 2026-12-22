import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crossings, layout, route } from '../src/layout.ts'
import { buildNodes, linkEnds, linkKey, merge, snapshot, type Agent, type Item } from '../src/model.ts'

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

test('a stuck agent counts as answered once a person writes to it, until it gets stuck again', () => {
  const human = agent('guja', 'guja', { human: true })
  const items = [msg(1, 'b', 'a', -4, null), msg(2, 'guja', 'a', -3, null)]
  const stuck = (min: number) => table(agent('a', 'guja', { status: 'needs_you', status_at: iso(min) }), agent('b', 'guja'), human)
  assert.equal(snapshot(stuck(-5), items, null).answered.a.id, 2)
  assert.deepEqual(snapshot(stuck(-1), items, null).answered, {}, 'asked again after the answer')
  assert.deepEqual(snapshot(stuck(-5), items.slice(0, 1), null).answered, {}, 'another agent writing is not an answer')
})

const crowd = (sizes: number[]) => buildNodes(table(...sizes.flatMap((k, g) => Array.from({ length: k }, (_, i) => agent(`g${g}-${i}`, `p${g}`)))), 'p0', now, false).nodes
const wire = (a: string, b: string) => ({ a, b })

test('layout: everything on the board, nothing on top of anything else, the same every time', () => {
  for (const sizes of [[0], [1], [2], [5, 2, 3, 2], [12, 1], [30], [4, 4, 4, 4, 4, 4, 4, 4]]) for (const aspect of [0.6, 1, 1.7]) {
    const nodes = crowd(sizes), wires = nodes.slice(1).map((n, i) => wire(nodes[(i * 7) % (i + 1)].id, n.id))
    const { pos, w, h } = layout(nodes, wires, aspect), pts = Object.values(pos), where = `${sizes} at ${aspect}`
    assert.equal(pts.length, nodes.length)
    for (const p of pts) assert.ok(p.x >= 75 && p.x <= w - 75 && p.y >= 30 && p.y <= h - 70, `${where}: outside`)
    pts.forEach((p, i) => pts.slice(i + 1).forEach((q) => assert.ok(Math.abs(p.x - q.x) >= 100 || Math.abs(p.y - q.y) >= 56, `${where}: overlap ${JSON.stringify([p, q])}`)))
    assert.deepEqual(layout([...nodes].reverse(), [...wires].reverse(), aspect).pos, pos, `${where}: not repeatable`)
  }
})

test('layout untangles wires, and wires bend around agents in their way', () => {
  // A chain that hops across the ring in name order: drawn as named it crosses itself, reseated it needn't.
  const nodes = crowd([6]), hops = ['g0-0', 'g0-3', 'g0-1', 'g0-4', 'g0-2', 'g0-5']
  const wires = hops.slice(1).map((n, i) => wire(hops[i], n))
  assert.equal(crossings(layout(nodes, wires, 1.5).pos, wires), 0)
  assert.equal(Math.abs(route('a', 'b', { a: { x: 0, y: 0 }, b: { x: 400, y: 0 } })), 0.07)
  assert.ok(Math.abs(route('a', 'b', { a: { x: 0, y: 0 }, b: { x: 200, y: 0 }, c: { x: 100, y: 0 } })) > 0.07)
})
