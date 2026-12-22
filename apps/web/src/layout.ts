// Where everything sits on the board, and how the wires run. Pure and repeatable: same agents and wires, same picture.
import type { Link, Node } from './model.ts'

export type Point = { x: number; y: number }
export type Place = { pos: Record<string, Point>; rings: Record<string, number>; w: number; h: number; boxes?: Record<string, Box>; seat?: Record<string, string> } // rings: the radius around each hub; seat: whose box a node is in
export type Box = Point & { w: number; h: number }
export type Shape = 'rooms' | 'columns' | 'circles'
type Group = { hub?: string; ids: string[] } // a person or a project in the middle, the agents around it
type Wire = Pick<Link, 'a' | 'b'>

const GAP = 145 // between neighbours on a ring: room for a name and a wire
const SIDE = 95, TOP = 44, BOTTOM = 76 // around a ring, so wires between groups have a corridor

// Evenly spaced points on a circle.
const ring = (k: number, r: number): Point[] => Array.from({ length: k }, (_, j) => {
  const t = (k === 2 ? -Math.PI / 4 : -Math.PI / 2) + (j / k) * 2 * Math.PI
  return { x: r * Math.cos(t), y: r * Math.sin(t) }
})

// Rings in rows, choosing the row width that leaves the biggest picture on a screen of this shape.
function pack(groups: Group[], aspect: number, gap: number): Place {
  const boxes = groups.map(({ hub, ids }) => {
    const k = ids.length, r = !k || (k === 1 && !hub) ? 0 : Math.max(125, (k * gap) / (2 * Math.PI))
    return { hub, ids, r, at: ring(k, r), w: 2 * r + 2 * SIDE, h: 2 * r + TOP + BOTTOM }
  })
  const total = boxes.reduce((s, b) => s + b.w, 0)
  let best: { rows: (typeof boxes)[]; w: number; h: number; size: number } | null = null
  for (let limit = Math.max(...boxes.map((b) => b.w)); ; limit += 80) {
    const rows: (typeof boxes)[] = []
    for (const b of boxes) {
      const row = rows.at(-1)
      if (row && row.reduce((s, x) => s + x.w, b.w) <= limit) row.push(b)
      else rows.push([b])
    }
    const w = Math.max(...rows.map((r) => r.reduce((s, b) => s + b.w, 0)))
    const h = rows.reduce((s, r) => s + Math.max(...r.map((b) => b.h)), 0)
    const size = Math.max(w / aspect, h)
    if (!best || size < best.size - 1) best = { rows, w, h, size }
    if (limit >= total) break
  }
  const { rows, w, h } = best!, pos: Place['pos'] = {}, rings: Place['rings'] = {}
  let y = 0
  for (const row of rows) {
    const tall = Math.max(...row.map((b) => b.h)), spare = (w - row.reduce((s, b) => s + b.w, 0)) / row.length
    let x = 0
    for (const b of row) {
      const cx = x + (b.w + spare) / 2, cy = y + (tall - BOTTOM + TOP) / 2
      if (b.hub) { pos[b.hub] = { x: cx, y: cy }; rings[b.hub] = b.r }
      b.ids.forEach((id, i) => { pos[id] = { x: cx + b.at[i].x, y: cy + b.at[i].y } })
      x += b.w + spare
    }
    y += tall
  }
  return { pos, rings, w, h }
}

const side = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
const cross = (a: Point, b: Point, c: Point, d: Point) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0

export function crossings(pos: Place['pos'], wires: Wire[]): number {
  let n = 0
  for (let i = 0; i < wires.length; i++) for (let j = i + 1; j < wires.length; j++) {
    const p = wires[i], q = wires[j]
    if (p.a !== q.a && p.a !== q.b && p.b !== q.a && p.b !== q.b && cross(pos[p.a], pos[p.b], pos[q.a], pos[q.b])) n++
  }
  return n
}

// How messy a picture is: crossings, wires running over someone else's dot, and long wires.
function mess(pos: Place['pos'], wires: Wire[], ids: string[]): number {
  let cost = crossings(pos, wires) * 150
  for (const { a, b } of wires) {
    const p = pos[a], q = pos[b], dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy) || 1
    cost += len
    for (const id of ids) {
      if (id === a || id === b) continue
      const c = pos[id], t = ((c.x - p.x) * dx + (c.y + 8 - p.y) * dy) / (len * len)
      if (t > 0 && t < 1 && Math.abs((c.x - p.x) * dy - (c.y + 8 - p.y) * dx) / len < 34) cost += 200
    }
  }
  return cost
}

const grouped = (nodes: Node[]): Group[] => [...new Set(nodes.map((n) => n.group))].sort().map((g) => {
  const all = nodes.filter((n) => n.group === g)
  return { hub: all.find((n) => n.hub)?.id, ids: all.filter((n) => !n.hub).map((n) => n.id).sort() }
})

// Each person (or project) sits in the middle of their agents. Seats and rings are swapped around for as long as that untangles the wires.
export function layout(nodes: Node[], links: Wire[], aspect: number, gap = GAP): Place {
  if (!nodes.length) return { pos: {}, rings: {}, w: 1, h: 1 }
  const ids = nodes.map((n) => n.id), known = new Set(ids)
  const wires = links.filter((l) => l.a !== l.b && known.has(l.a) && known.has(l.b)).sort((p, q) => (p.a + p.b < q.a + q.b ? -1 : 1))
  let groups = grouped(nodes)
  let best = pack(groups, aspect, gap), cost = mess(best.pos, wires, ids)
  // shortcut: a fixed work budget, so a very large board stays quick but less tidy; use a real graph layout if boards pass ~60 agents.
  let budget = 6e6
  const price = wires.length * (wires.length / 2 + ids.length) + 1
  const attempt = (next: Group[]) => {
    if ((budget -= price) < 0) return false
    const p = pack(next, aspect, gap), c = mess(p.pos, wires, ids)
    if (c >= cost - 1) return false
    groups = next; best = p; cost = c
    return true
  }
  const swap = <T,>(list: T[], i: number, j: number) => list.map((x, n) => (n === i ? list[j] : n === j ? list[i] : x))
  for (let better = true; better && budget > 0;) {
    better = false
    for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) better = attempt(swap(groups, i, j)) || better
    for (let g = 0; g < groups.length; g++) {
      const put = (seats: string[]) => attempt(groups.map((x, n) => (n === g ? { ...x, ids: seats } : x)))
      for (let i = 0; i < groups[g].ids.length; i++) {
        for (let j = i + 1; j < groups[g].ids.length; j++) better = put(swap(groups[g].ids, i, j)) || better
        better = put([...groups[g].ids.slice(i), ...groups[g].ids.slice(0, i)]) || better
        better = put([...groups[g].ids.slice(i), ...groups[g].ids.slice(0, i)].reverse()) || better
      }
    }
  }
  return best
}

// A wire is a cubic Bézier: x,y of both ends and both handles. bend is how far it bows out, as a share of its length.
export type Curve = [number, number, number, number, number, number, number, number]
export function curve(p: Point, q: Point, bend: number): Curve {
  const dx = q.x - p.x, dy = q.y - p.y, ox = -dy * bend, oy = dx * bend
  return [p.x, p.y, p.x + dx * 0.28 + ox, p.y + dy * 0.28 + oy, p.x + dx * 0.72 + ox, p.y + dy * 0.72 + oy, q.x, q.y]
}
export function along(c: Curve, t: number): Point {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t
  return { x: a * c[0] + b * c[2] + d * c[4] + e * c[6], y: a * c[1] + b * c[3] + d * c[5] + e * c[7] }
}

// tiles: people and projects, and how far their name reaches below them.
// The bend that keeps a wire off everyone else's dot and name, unless that takes a big detour: crossing one name beats leaving the board.
export function route(a: string, b: string, pos: Place['pos'], tiles: Record<string, number> = {}): number {
  let best = 0, least = Infinity
  const all = Object.values(pos), top = Math.min(...all.map((p) => p.y)) - 40, bottom = Math.max(...all.map((p) => p.y)) + 70
  const short = Math.hypot(pos[a].x - pos[b].x, pos[a].y - pos[b].y) < 320 // a wide bow on a long wire leaves the board
  for (const bend of [0.07, -0.07, 0.16, -0.16, 0.26, -0.26, ...(short ? [0.4, -0.4] : [])]) {
    const c = curve(pos[a], pos[b], bend), hit = new Set<string>()
    let out = false
    for (let i = 1; i < 30; i++) {
      const m = along(c, i / 30)
      if (m.y < top || m.y > bottom) out = true
      for (const id in pos) {
        if (id === a || id === b) continue
        const dx = Math.abs(m.x - pos[id].x), dy = m.y - pos[id].y
        if (id in tiles ? dx < tiles[id] * 0.7 && dy > -32 && dy < tiles[id] : Math.hypot(dx, dy) < 18 || (dx < 50 && dy > 10 && dy < 34)) hit.add(id)
      }
    }
    const cost = [...hit].reduce((n, id) => n + (id in tiles ? 3 : 1), 0) + Math.abs(bend) * 4 + (out ? 4 : 0)
    if (cost < least) { least = cost; best = bend }
    if (!hit.size && !out) break
  }
  return best
}

// Rectangles instead of circles. rooms: they share the whole screen, bigger with more agents. columns: one each, agents listed below.
// Always in the same order (rooms by size, then by name), so everything stays where you remember it.
const HEAD = 66, CELL = 100, CELL_W = 118, ROOM = 185 // a box's header, the least room for an agent, the narrowest room
const COL = 212, ROW = 78, BETWEEN = 16, EDGE = 20
export function boxes(nodes: Node[], W: number, H: number, shape: 'rooms' | 'columns'): Place {
  const late = (g: Group) => (!g.hub ? 2 : g.hub === '#' ? 1 : 0) // agents of every project, then people, come last
  const groups = grouped(nodes).sort((a, b) => late(a) - late(b) || (shape === 'rooms' ? b.ids.length - a.ids.length : 0))
  const place = { pos: {} as Place['pos'], rings: {}, boxes: {} as Record<string, Box>, seat: {} as Record<string, string> }
  const put = (g: Group, box: Box, at: (i: number) => Point) => {
    const key = g.hub ?? `~${g.ids[0]}`
    place.boxes[key] = box
    if (g.hub) { place.pos[g.hub] = { x: box.x + 36, y: box.y + 34 }; place.seat[g.hub] = key }
    g.ids.forEach((id, i) => { place.pos[id] = at(i); place.seat[id] = key })
  }
  if (!groups.length || !W || !H) return { ...place, w: 1, h: 1 }

  if (shape === 'columns') {
    const cols = groups.filter((g) => g.hub), rest = groups.filter((g) => !g.hub)
    const tall = (row: Group[]) => HEAD + Math.max(...row.map((g) => g.ids.length)) * ROW + 6
    const split = (per: number) => Array.from({ length: Math.ceil(cols.length / per) }, (_, r) => cols.slice(r * per, (r + 1) * per))
    const size = (per: number) => ({ w: Math.max(per * (COL + BETWEEN) - BETWEEN, ...rest.map((g) => g.ids.length * COL)) + 2 * EDGE, h: split(per).reduce((s, row) => s + tall(row) + BETWEEN, 0) + rest.length * (ROW + BETWEEN) + 2 * EDGE - BETWEEN })
    let per = Math.max(1, cols.length)
    const scale = (p: number) => Math.min(W / size(p).w, H / size(p).h)
    for (let p = per - 1; p > 0; p--) if (scale(p) > scale(per) * 1.05) per = p
    const { w, h } = size(per)
    let y = EDGE
    for (const row of split(per)) {
      const x0 = (w - row.length * (COL + BETWEEN) + BETWEEN) / 2, high = tall(row)
      row.forEach((g, c) => { const x = x0 + c * (COL + BETWEEN), top = y; put(g, { x, y, w: COL, h: high }, (i) => ({ x: x + 36, y: top + HEAD + 26 + i * ROW })) })
      y += high + BETWEEN
    }
    for (const g of rest) {
      const wide = g.ids.length * COL, x = (w - wide) / 2, top = y
      put(g, { x, y, w: wide, h: ROW }, (i) => ({ x: x + 36 + i * COL, y: top + ROW / 2 }))
      y += ROW + BETWEEN
    }
    return { ...place, w, h }
  }

  const head = (g: Group) => (g.hub ? HEAD : 24), need = (g: Group, w: number) => head(g) + Math.ceil(g.ids.length / Math.max(1, Math.floor(w / CELL_W))) * CELL
  const plan = (w: number, count: number) => { // rooms in this many rows, each about as full as the others
    const rows: Group[][] = [[]], total = groups.reduce((s, g) => s + g.ids.length, 0)
    let sum = 0
    for (const g of groups) { if (rows.at(-1)!.length && rows.length < count && sum >= (total * rows.length) / count) rows.push([]); rows.at(-1)!.push(g); sum += g.ids.length }
    if (rows.some((r) => r.length * ROOM > w)) return null
    const sized = rows.map((row) => { const all = row.reduce((s, g) => s + g.ids.length, 0) || 1; return row.map((g) => ({ g, w: ROOM + (w - ROOM * row.length) * (g.ids.length / all) })) })
    const highs = sized.map((row) => Math.max(...row.map((r) => need(r.g, r.w))))
    return { sized, highs, h: highs.reduce((s, x) => s + x, 0) }
  }
  // As large as fits. When nothing does (a phone, a crowd), the board gets taller than the screen and you drag it.
  const least = W < 600 ? 0.8 : 0.6
  let best: NonNullable<ReturnType<typeof plan>> | null = null, k = 1.15
  for (; ; k -= 0.05) {
    for (let count = 1; count <= groups.length; count++) { const p = plan(W / k, count); if (p && (!best || p.h < best.h)) best = p }
    if (best && best.h <= H / k) break
    if (k - 0.05 < least && best) break
    best = null
  }
  const w = W / k, h = Math.max(H / k, best.h)
  let y = 0
  best.sized.forEach((row, r) => {
    const high = best.highs[r] * (h / best.h)
    let x = 0
    for (const { g, w: wide } of row) {
      const n = g.ids.length, free = high - head(g)
      let cols = 1, least = Infinity
      for (let c = 1; c <= Math.min(n, Math.max(1, Math.floor(wide / CELL_W))); c++) {
        const rows = Math.ceil(n / c)
        if (rows * CELL > free + 0.5) continue
        const off = Math.abs(Math.log(wide / c / (free / rows) / 1.2)) + (rows * c - n) * 0.15
        if (off < least) { least = off; cols = c }
      }
      const rows = Math.max(1, Math.ceil(n / cols)), cell = Math.min(free / rows, 160), top = y + head(g) + (free - rows * cell) / 2, left = x
      put(g, { x, y, w: wide, h: high }, (i) => ({ x: left + (wide / cols) * ((i % cols) + 0.5), y: top + cell * Math.floor(i / cols) + cell / 2 - 18 }))
      x += wide
    }
    y += high
  })
  return { ...place, w, h }
}

// A wire between boxes: up from the agent, along the gap above its row, and down the edge between the boxes. jog keeps neighbours apart.
export function elbow(p: Point, q: Point, from: Box, to: Box, gap: number, jog: number): Point[] {
  const la = p.y - 26 + jog, lb = q.y - 26 + jog
  let x: number
  if (from === to) {
    if (Math.abs(p.y - q.y) < 4) return [p, { x: p.x, y: la }, { x: q.x, y: la }, q]
    x = Math.min(p.x, q.x) - 25 + jog
  } else x = (from.x + from.w <= to.x + 1 ? from.x + from.w + gap / 2 : to.x + to.w <= from.x + 1 ? from.x - gap / 2 : Math.min(from.x, to.x) + 8) + jog
  return [p, { x: p.x, y: la }, { x, y: la }, { x, y: lb }, { x: q.x, y: lb }, q]
}
// Its corners rounded off, as points close enough together to draw.
export function rounded(c: Point[], r = 9): Point[] {
  const list = c.filter((p, i) => !i || Math.hypot(p.x - c[i - 1].x, p.y - c[i - 1].y) > 0.5), out = [list[0]]
  for (let i = 1; i < list.length - 1; i++) {
    const p = list[i - 1], q = list[i], s = list[i + 1], d1 = Math.hypot(p.x - q.x, p.y - q.y), d2 = Math.hypot(s.x - q.x, s.y - q.y), R = Math.min(r, d1 / 2, d2 / 2)
    const a = { x: q.x + ((p.x - q.x) * R) / d1, y: q.y + ((p.y - q.y) * R) / d1 }, b = { x: q.x + ((s.x - q.x) * R) / d2, y: q.y + ((s.y - q.y) * R) / d2 }
    for (let t = 0; t <= 1; t += 0.25) out.push({ x: (1 - t) ** 2 * a.x + 2 * t * (1 - t) * q.x + t * t * b.x, y: (1 - t) ** 2 * a.y + 2 * t * (1 - t) * q.y + t * t * b.y })
  }
  return [...out, list.at(-1)!]
}
// Where you are after a share t of the way along these points.
export function walk(points: Point[]): (t: number) => Point {
  const far = [0]
  for (let i = 1; i < points.length; i++) far.push(far[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y))
  return (t) => {
    const d = far.at(-1)! * t
    let i = 1
    while (i < points.length - 1 && far[i] < d) i++
    const f = points.length < 2 ? 0 : (d - far[i - 1]) / (far[i] - far[i - 1] || 1), a = points[i - 1], b = points[i] ?? a
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
  }
}
