// What the dashboard knows and how the switchboard is worked out from it. No React, no DOM: tested in test/model.test.ts.
export type Status = 'idle' | 'working' | 'needs_you' | 'blocked' | 'done'
export type Agent = {
  name: string; owner: string; role: string | null; human?: boolean // human: a person writing from the dashboard
  project?: string | null; choices?: string[] | null // choices: answers a stuck agent offers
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
export const isStuck = (s: Status) => s === 'needs_you' || s === 'blocked'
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

// In a project the handle ends in it (builder.invoices); the dashboard shows just "builder".
export const labelOf = (a: Agent) => (a.project && a.name.endsWith(`.${a.project}`) ? a.name.slice(0, -a.project.length - 1) : a.name)

// One project: its agents, whoever they talk with, and what was said there. null = everything.
export function scope(agents: Record<string, Agent>, items: Item[], project: string | null) {
  if (!project) return { agents, items }
  const inside = (name: string) => agents[name]?.project === project
  const seen = items.filter((i) => i.kind === 'message' ? inside(i.m.sender) || inside(i.m.recipient) : inside(i.s.agent))
  const talking = new Set(seen.flatMap((i) => (i.kind === 'message' ? [i.m.sender, i.m.recipient] : [])))
  return { items: seen, agents: Object.fromEntries(Object.entries(agents).filter(([name]) => inside(name) || talking.has(name))) }
}

// Everyone gets a colour of their own; you are always the first. Orange stays free: it means "needs you".
const TINTS = ['#8DB4D6', '#C4A1CF', '#9DC3A0', '#D3C07E', '#D79AA8', '#7FC4C1']
export function tints(agents: Record<string, Agent>, me: string): Record<string, string> {
  const people = new Set(Object.values(agents).map((a) => (a.human ? a.name : a.owner)).sort())
  people.delete(me)
  return Object.fromEntries([me, ...people].map((p, i) => [p, TINTS[i % TINTS.length]]))
}

// Agents grouped around the person who runs them. Agents nobody has seen for a day stay out unless they are stuck or asked for.
export function buildNodes(agents: Record<string, Agent>, me: string, now: number, showAll: boolean) {
  const list = Object.values(agents)
  const stale = (a: Agent) => !isStuck(a.status) && !(a.last_seen && now - Date.parse(a.last_seen) < 24 * HOUR)
  const bots = list.filter((a) => !a.human)
  const shown = bots.filter((a) => showAll || !stale(a))
  const people = new Set([me, ...shown.map((a) => a.owner), ...list.filter((a) => a.human).map((a) => a.name)])
  const nodes: Node[] = shown.map((a) => ({ id: a.name, label: labelOf(a), group: a.owner, person: false, agent: a }))
  for (const p of people) {
    if (!p) continue // registered without an owner
    const handle = /^[a-z0-9.-]+$/.test(p) && (!agents[p] || agents[p].human)
    nodes.push({ id: handle ? p : `~${p}`, label: p, group: p, person: true, agent: handle ? agents[p] : undefined })
  }
  return { nodes: nodes.sort((a, b) => a.id.localeCompare(b.id)), hidden: bots.length - shown.length }
}

export type Link = { key: string; a: string; b: string; n: number; last: number } // a and b in linkKey order
export type Snapshot = {
  seen: Item[]; links: Link[]; waiting: Record<string, number>
  status: Record<string, { status: Status; note: string | null; since: number }>
  answered: Record<string, Message> // stuck agents a person has written to since: it's their move again
}

// The board at one moment. t = null is live (current statuses); a time replays the history up to then.
export function snapshot(agents: Record<string, Agent>, items: Item[], t: number | null): Snapshot {
  const seen = t === null ? items : items.filter((i) => itemAt(i) <= t)
  const links = new Map<string, Link>()
  const waiting: Snapshot['waiting'] = {}
  const status: Snapshot['status'] = {}
  for (const a of Object.values(agents)) status[a.name] =
    t === null ? { status: a.status, note: a.note, since: a.status_at ? Date.parse(a.status_at) : 0 } : { status: 'idle', note: null, since: 0 }
  for (const i of seen) {
    if (i.kind === 'status') { if (t !== null) status[i.s.agent] = { status: i.s.status, note: i.s.note, since: itemAt(i) }; continue }
    const { sender: a, recipient: b, delivered_at } = i.m
    const key = linkKey(a, b), [x, y] = a < b ? [a, b] : [b, a]
    const link = links.get(key) ?? { key, a: x, b: y, n: 0, last: 0 }
    links.set(key, { ...link, n: link.n + 1, last: itemAt(i) })
    // People read on the dashboard, so their messages are never marked delivered.
    if (!agents[b]?.human && (!delivered_at || (t !== null && Date.parse(delivered_at) > t))) waiting[b] = (waiting[b] ?? 0) + 1
  }
  const answered: Snapshot['answered'] = {}
  for (const i of seen) {
    if (i.kind !== 'message' || !agents[i.m.sender]?.human) continue
    const st = status[i.m.recipient]
    if (st && isStuck(st.status) && itemAt(i) > st.since) answered[i.m.recipient] = i.m
  }
  return { seen, links: [...links.values()], waiting, status, answered }
}
