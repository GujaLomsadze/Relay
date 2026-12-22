// What the dashboard knows and how the switchboard is worked out from it. No React, no DOM: tested in test/model.test.ts.
export type Status = 'idle' | 'working' | 'needs_you' | 'blocked' | 'done'
export type Agent = {
  name: string; owner: string; role: string | null; human?: boolean // human: a person writing from the dashboard
  status: Status; note: string | null; status_at: string | null; last_seen: string | null
}
export type Message = {
  id: number; sender: string; recipient: string; thread: string | null; body: string
  created_at: string; delivered_at: string | null
}
export type StatusChange = { id: number; agent: string; status: Status; note: string | null; at: string }
export type FeedEvent =
  | { type: 'agent'; agent: Agent }
  | { type: 'message'; message: Message }
  | { type: 'status'; status: StatusChange }
  | { type: 'delivered'; ids: number[]; at: string }
export type Item = { kind: 'message'; m: Message } | { kind: 'status'; s: StatusChange }

export const HOUR = 3_600_000
const ONLINE_MS = 15_000 // relay mcp polls every 2 s

export const online = (a?: Agent, now = Date.now()) => !!a?.last_seen && now - Date.parse(a.last_seen) < ONLINE_MS
export const itemKey = (i: Item) => (i.kind === 'message' ? `m${i.m.id}` : `s${i.s.id}`)
export const itemAt = (i: Item) => Date.parse(i.kind === 'message' ? i.m.created_at : i.s.at)
export const toItem = (e: FeedEvent): Item | null =>
  e.type === 'message' ? { kind: 'message', m: e.message } : e.type === 'status' ? { kind: 'status', s: e.status } : null

// History and live events overlap after a reconnect: keep one of each, the newer copy, in time order.
export function merge(old: Item[], more: Item[]): Item[] {
  const byKey = new Map([...old, ...more].map((i) => [itemKey(i), i]))
  return [...byKey.values()].sort((a, b) => itemAt(a) - itemAt(b)).slice(-1000)
}

// A selection is a node id or a cable. Agent names can't hold "|"; owner names can, so person ids start with "~" when they aren't a handle.
export const linkKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)
export const linkEnds = (sel: string | null) => (sel && !sel.startsWith('~') && sel.includes('|') ? sel.split('|') as [string, string] : null)

export type Node = { id: string; label: string; group: string; person: boolean; agent?: Agent }

// Agents grouped around the person who runs them. Agents nobody has seen for a day stay out unless they are stuck or asked for.
export function buildNodes(agents: Record<string, Agent>, me: string, now: number, showAll: boolean) {
  const list = Object.values(agents)
  const stale = (a: Agent) => a.status !== 'needs_you' && a.status !== 'blocked' && !(a.last_seen && now - Date.parse(a.last_seen) < 24 * HOUR)
  const bots = list.filter((a) => !a.human)
  const shown = bots.filter((a) => showAll || !stale(a))
  const people = new Set([me, ...shown.map((a) => a.owner), ...list.filter((a) => a.human).map((a) => a.name)])
  const nodes: Node[] = shown.map((a) => ({ id: a.name, label: a.name, group: a.owner, person: false, agent: a }))
  for (const p of people) {
    if (!p) continue // registered without an owner
    const handle = /^[a-z0-9.-]+$/.test(p) && (!agents[p] || agents[p].human)
    nodes.push({ id: handle ? p : `~${p}`, label: p, group: p, person: true, agent: handle ? agents[p] : undefined })
  }
  return { nodes: nodes.sort((a, b) => a.id.localeCompare(b.id)), hidden: bots.length - shown.length }
}

export type Link = { key: string; a: string; b: string; n: number; last: number }
export type Snapshot = {
  seen: Item[]; links: Link[]; waiting: Record<string, number>
  status: Record<string, { status: Status; note: string | null }>
}

// The board at one moment. t = null is live (current statuses); a time replays the history up to then.
export function snapshot(agents: Record<string, Agent>, items: Item[], t: number | null): Snapshot {
  const seen = t === null ? items : items.filter((i) => itemAt(i) <= t)
  const links = new Map<string, Link>()
  const waiting: Snapshot['waiting'] = {}
  const status: Snapshot['status'] = {}
  for (const a of Object.values(agents)) status[a.name] = t === null ? a : { status: 'idle', note: null }
  for (const i of seen) {
    if (i.kind === 'status') { if (t !== null) status[i.s.agent] = i.s; continue }
    const { sender: a, recipient: b, delivered_at } = i.m
    const key = linkKey(a, b)
    const link = links.get(key) ?? { key, a, b, n: 0, last: 0 }
    links.set(key, { ...link, n: link.n + 1, last: itemAt(i) })
    // People read on the dashboard, so their messages are never marked delivered.
    if (!agents[b]?.human && (!delivered_at || (t !== null && Date.parse(delivered_at) > t))) waiting[b] = (waiting[b] ?? 0) + 1
  }
  return { seen, links: [...links.values()], waiting, status }
}

export type Point = { x: number; y: number }

// Evenly spaced points on an ellipse, by distance along it (equal angles would bunch up at the ends of a flat one).
function ring(k: number, rx: number, ry: number, start: number): Point[] {
  const N = 240, pts: Point[] = [], len = [0]
  for (let i = 0; i <= N; i++) {
    const t = start + (i / N) * 2 * Math.PI
    pts.push({ x: rx * Math.cos(t), y: ry * Math.sin(t) })
    if (i) len.push(len[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y))
  }
  return Array.from({ length: k }, (_, j) => pts[len.findIndex((l) => l >= (j / k) * len[N] - 1e-9)])
}

// Fixed places, no physics: one ring of agents per person, rings packed in rows. Same nodes and size, same picture.
// Returns the height it needs, which can be more than H; the stage scrolls then.
export function layout(nodes: Node[], me: string, W: number, H: number): { pos: Record<string, Point>; height: number } {
  const small = W < 600
  const gap = small ? 104 : 150 // room for a name and a note between neighbours
  const padX = small ? 58 : 78, top = 44, bottom = small ? 54 : 74
  const groups = [...new Set(nodes.map((n) => n.group))].sort((a, b) => a.localeCompare(b))
    .map((id) => ({ id, hub: nodes.find((n) => n.group === id && n.person), members: nodes.filter((n) => n.group === id && !n.person) }))
  const mine = groups.findIndex((g) => g.id === me)
  if (mine >= 0) groups.splice(groups.length >> 1, 0, ...groups.splice(mine, 1)) // your own agents sit in the middle

  const pack = (s: number) => {
    const boxes = groups.map(({ hub, members }) => {
      const k = members.length
      const rx = k ? Math.max(40, Math.min(W / 2 - padX, Math.max(small ? 100 : 108, (k * gap) / 6.6) * s)) : 0
      const need = (k * gap) / (2 * Math.PI)
      const ry = k ? Math.max(k < 3 ? 76 : 104 * s, Math.sqrt(Math.max(0, 2 * need * need - rx * rx))) : 0
      return { hub, members, rx, ry, w: 2 * rx + 2 * padX, h: 2 * ry + top + bottom }
    })
    const rows: (typeof boxes)[] = []
    for (const b of boxes) {
      const row = rows.at(-1)
      if (row && row.reduce((sum, x) => sum + x.w, b.w) <= W) row.push(b)
      else rows.push([b])
    }
    const heights = rows.map((r) => Math.max(...r.map((b) => b.h)))
    return { rows, heights, total: heights.reduce((a, b) => a + b, 0) }
  }
  let best = pack(1)
  for (let s = 1.6; s > 1; s -= 0.1) { const p = pack(s); if (p.total <= H) { best = p; break } }

  const pos: Record<string, Point> = {}
  const height = Math.max(H, best.total)
  const spareY = (height - best.total) / best.rows.length
  let y = 0
  best.rows.forEach((row, r) => {
    const spareX = Math.max(0, W - row.reduce((sum, b) => sum + b.w, 0)) / row.length
    const h = best.heights[r] + spareY
    let x = 0
    for (const b of row) {
      const cx = x + (b.w + spareX) / 2, cy = y + (h - bottom + top) / 2
      if (b.hub) pos[b.hub.id] = { x: cx, y: cy }
      // Spare width goes into wider rings. Two agents sit on a slant, so neither covers the person between them.
      const k = b.members.length, rx = b.rx + Math.min(b.rx * 0.8, spareX * 0.35)
      const at = ring(k, rx, b.ry, k === 2 ? -Math.PI / 4 : -Math.PI / 2)
      b.members.forEach((n, i) => { pos[n.id] = { x: cx + at[i].x, y: cy + at[i].y } })
      x += b.w + spareX
    }
    y += h
  })
  return { pos, height }
}
