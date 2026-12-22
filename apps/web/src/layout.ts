// Where everything sits on the board, and how the wires run. Pure and repeatable: same agents and wires, same picture.
import type { Link, Node } from './model.ts'

export type Point = { x: number; y: number }
export type Place = { pos: Record<string, Point>; rings: Record<string, number>; w: number; h: number } // rings: the radius around each hub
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

// Each person (or project) sits in the middle of their agents. Seats and rings are swapped around for as long as that untangles the wires.
export function layout(nodes: Node[], links: Wire[], aspect: number, gap = GAP): Place {
  if (!nodes.length) return { pos: {}, rings: {}, w: 1, h: 1 }
  const ids = nodes.map((n) => n.id), known = new Set(ids)
  const wires = links.filter((l) => l.a !== l.b && known.has(l.a) && known.has(l.b)).sort((p, q) => (p.a + p.b < q.a + q.b ? -1 : 1))
  let groups: Group[] = [...new Set(nodes.map((n) => n.group))].sort().map((g) => {
    const all = nodes.filter((n) => n.group === g)
    return { hub: all.find((n) => n.hub)?.id, ids: all.filter((n) => !n.hub).map((n) => n.id).sort() }
  })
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
