import assert from 'node:assert/strict'
import { test } from 'node:test'
import { along, boxes, crossings, curve, elbow, layout, rounded, route, walk } from '../src/layout.ts'
import { buildNodes, faces, flows, initials, linkEnds, linkKey, merge, scope, snapshot, tints, type Agent, type Item } from '../src/model.ts'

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
  const row = { a: { x: 0, y: 0 }, b: { x: 900, y: 0 }, c: { x: 450, y: -20 }, d: { x: 450, y: 60 } }, bend = route('a', 'b', row)
  for (let i = 0; i <= 20; i++) assert.ok(along(curve(row.a, row.b, bend), i / 20).y > -61, 'a wire stays on the board')
  assert.ok(Math.abs(route('a', 'b', { a: { x: 0, y: 0 }, b: { x: 200, y: 0 }, c: { x: 100, y: 0 } })) > 0.07)
})

test('a project shows its agents, whoever they talk with, and what was said there', () => {
  const agents = table(agent('builder.invoices', 'guja', { project: 'invoices' }), agent('builder.website', 'nika', { project: 'website' }),
    agent('docs', 'guja'), agent('infra', 'sam'), agent('sam', 'sam', { human: true }))
  const items = [msg(1, 'docs', 'builder.invoices', -5, null), msg(2, 'builder.website', 'infra', -4, null), msg(3, 'sam', 'builder.website', -3, null),
    { kind: 'status', s: { id: 1, agent: 'docs', status: 'done', note: null, at: iso(-1) } } as Item]
  const names = (p: string | null) => Object.keys(scope(agents, items, p).agents).sort()
  assert.deepEqual(names('invoices'), ['builder.invoices', 'docs'])
  assert.deepEqual(names('website'), ['builder.website', 'infra', 'sam'])
  assert.equal(names(null).length, 5)
  assert.deepEqual(scope(agents, items, 'website').items.map((i) => i.kind === 'message' && i.m.id), [2, 3])
  assert.deepEqual(buildNodes(agents, 'guja', now, false).nodes.filter((n) => n.label === 'builder').map((n) => n.id), ['builder.invoices', 'builder.website'])
  const t = tints(agents, 'guja')
  assert.equal(new Set([t.guja, t.nika, t.sam]).size, 3, 'everyone has their own colour')
})

test('people sit in the middle of their agents', () => {
  const nodes = crowd([5, 3]), { pos, rings } = layout(nodes, [], 1.5)
  for (const n of nodes) if (!n.person) assert.ok(Math.abs(Math.hypot(pos[n.id].x - pos[n.group].x, pos[n.id].y - pos[n.group].y) - rings[n.group]) < 0.01)
})

test('by project: agents around their project, people beside it; the overview adds up what projects say to each other', () => {
  const agents = table(agent('api', 'nika', { project: 'backend' }), agent('db', 'guja', { project: 'data' }), agent('db2', 'guja', { project: 'data' }), agent('helper', 'sam'), agent('sam', 'sam', { human: true }))
  const { nodes } = buildNodes(agents, 'guja', now, false, 'project'), at = Object.fromEntries(nodes.map((n) => [n.id, n.group]))
  assert.deepEqual(at, { '#': '#', '#backend': '#backend', '#data': '#data', api: '#backend', db: '#data', db2: '#data', helper: '#', guja: 'people', sam: 'people' })
  const { pos, rings } = layout(nodes, [], 1.5)
  assert.equal(Object.keys(pos).length, 9)
  assert.deepEqual(Object.keys(rings).sort(), ['#', '#backend', '#data'])
  assert.deepEqual(buildNodes(agents, 'guja', now, false, 'overview').nodes.map((n) => n.id).sort(), ['#', '#backend', '#data', 'guja', 'sam'])

  const { links } = snapshot(agents, [msg(1, 'api', 'db', -5, null), msg(2, 'db2', 'api', -4, null), msg(3, 'db', 'db2', -3, null), msg(4, 'sam', 'helper', -2, null)], null)
  assert.deepEqual(flows(links, agents).map((l) => [l.key, l.n]), [['#backend|#data', 2], ['#|sam', 1]], 'talk inside a project stays out')
  assert.deepEqual(linkEnds('#backend|#data'), ['#backend', '#data'])
})

test('everyone has their own icon, the same for every viewer', () => {
  const agents = table(...['guja', 'nika', 'sam', 'luka', 'ana'].map((o) => agent(`a-${o}`, o)))
  const f = faces(agents, 'guja', 6)
  assert.equal(new Set(Object.values(f)).size, 5)
  assert.deepEqual(faces(agents, 'sam', 6), f)
  assert.equal(Object.keys(faces(agents, 'guja', 3)).length, 5, 'more people than icons still works')
  assert.deepEqual(['claude-1', 'builder', 'a', 'shop-db'].map(initials), ['C1', 'BU', 'A', 'SD'])
})

test('floor plan and columns: everyone inside their own box, no boxes or agents on top of each other', () => {
  for (const sizes of [[1], [6, 6, 4, 3, 4], [12, 1], [30], [3, 3, 3, 3, 3, 3, 3, 3, 3], [25, 20, 10, 5]]) for (const [W, H] of [[1036, 740], [390, 520], [500, 800], [1900, 900]]) for (const shape of ['rooms', 'columns'] as const) {
    const agents = table(...sizes.flatMap((k, g) => Array.from({ length: k }, (_, i) => agent(`g${g}-${i}`, `p${g}`, { project: g ? `x${g}` : null }))), agent('sam', 'sam', { human: true }))
    const { nodes } = buildNodes(agents, 'p0', now, false, 'project'), p = boxes(nodes, W, H, shape), where = `${shape} ${sizes} at ${W}x${H}`
    assert.equal(Object.keys(p.pos).length, nodes.length, where)
    const list = Object.values(p.boxes!)
    list.forEach((a, i) => { assert.ok(a.x >= -0.5 && a.y >= -0.5 && a.x + a.w <= p.w + 0.5 && a.y + a.h <= p.h + 0.5, `${where}: box off the board`)
      list.slice(i + 1).forEach((b) => assert.ok(a.x + a.w <= b.x + 0.5 || b.x + b.w <= a.x + 0.5 || a.y + a.h <= b.y + 0.5 || b.y + b.h <= a.y + 0.5, `${where}: boxes overlap`)) })
    for (const n of nodes) { const b = p.boxes![p.seat![n.id]], c = p.pos[n.id]; assert.ok(c.x >= b.x + 30 && c.x <= b.x + b.w - 30 && c.y >= b.y + 25 && c.y <= b.y + b.h - 25, `${where}: ${n.id} outside its box`) }
    const pts = nodes.map((n) => p.pos[n.id])
    pts.forEach((a, i) => pts.slice(i + 1).forEach((b) => assert.ok(Math.abs(a.x - b.x) >= 90 || Math.abs(a.y - b.y) >= 55, `${where}: overlap ${JSON.stringify([a, b])}`)))
    assert.deepEqual(boxes([...nodes].reverse(), W, H, shape).pos, p.pos, `${where}: not repeatable`)
  }
})

test('wires between boxes start and end at their agents and run at an even pace', () => {
  const p = { x: 50, y: 100 }, q = { x: 350, y: 300 }, at = walk(rounded(elbow(p, q, { x: 0, y: 0, w: 200, h: 400 }, { x: 200, y: 0, w: 200, h: 400 }, 0, 0)))
  assert.deepEqual([at(0), at(1)], [p, q])
  const steps = Array.from({ length: 50 }, (_, i) => Math.hypot(at((i + 1) / 50).x - at(i / 50).x, at((i + 1) / 50).y - at(i / 50).y))
  assert.ok(Math.max(...steps) < 1.05 * (steps.reduce((a, b) => a + b) / 50 + 1))
  assert.equal(at(0.5).x, 200, 'down the wall between the boxes')
})
