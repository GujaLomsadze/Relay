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

// How the board is arranged: around the people, around the projects, or only the projects and what goes on between them.
export type By = 'person' | 'project' | 'overview'
// hub: sits in the middle of its group. runs: the agents of a project tile.
export type Node = { id: string; label: string; group: string; person: boolean; hub: boolean; agent?: Agent; runs?: string[] }

// A project is "#name" wherever an id is expected; "#" holds the agents that help in every project. No handle has a "#".
export const isProject = (id: string) => id.startsWith('#')
export const projectName = (id: string) => id.slice(1) || 'Any project'
export const home = (agents: Record<string, Agent>, id: string) => (agents[id] && !agents[id].human ? `#${agents[id].project ?? ''}` : id)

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
const PROJECT_TINTS = ['#7FC4C1', '#A6ABE3', '#D6A2CB', '#B8C780', '#DDB48F', '#8FB8E0']
const peopleIn = (agents: Record<string, Agent>) => [...new Set(Object.values(agents).map((a) => (a.human ? a.name : a.owner)))].sort()
export function tints(agents: Record<string, Agent>, me: string): Record<string, string> {
  const projects = [...new Set(Object.values(agents).flatMap((a) => a.project ?? []))].sort()
  return Object.fromEntries([['#', '#A3A199'], ...projects.map((p, i) => [`#${p}`, PROJECT_TINTS[i % PROJECT_TINTS.length]]),
    ...[me, ...peopleIn(agents).filter((p) => p !== me)].map((p, i) => [p, TINTS[i % TINTS.length]])])
}

// Which of n icons each person has: picked by name, so everyone sees the same one, and shared only when all are taken.
export function faces(agents: Record<string, Agent>, me: string, n: number): Record<string, number> {
  const face: Record<string, number> = {}, taken = new Set<number>()
  for (const p of [...new Set([...peopleIn(agents), me])].sort()) {
    let i = [...p].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % n
    while (taken.size < n && taken.has(i)) i = (i + 1) % n
    taken.add(i); face[p] = i
  }
  return face
}

// claude-1 is C1, builder is BU: agents with the same first letter stay apart.
export const initials = (s: string) => {
  const parts = s.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  return (parts.length > 1 ? parts[0][0] + parts.at(-1)![0] : (parts[0] ?? '?').slice(0, 2)).toUpperCase()
}

// Agents around whoever runs them, or around their project. Agents nobody has seen for a day stay out unless they are stuck or asked for.
export function buildNodes(agents: Record<string, Agent>, me: string, now: number, showAll: boolean, by: By = 'person') {
  const list = Object.values(agents)
  const stale = (a: Agent) => !isStuck(a.status) && !(a.last_seen && now - Date.parse(a.last_seen) < 24 * HOUR)
  const bots = list.filter((a) => !a.human)
  const shown = bots.filter((a) => showAll || !stale(a))
  const people = new Set([me, ...(by === 'person' ? shown.map((a) => a.owner) : []), ...list.filter((a) => a.human).map((a) => a.name)])
  const nodes: Node[] = by === 'overview' ? [] : shown.map((a) => ({ id: a.name, label: labelOf(a), group: by === 'person' ? a.owner : home(agents, a.name), person: false, hub: false, agent: a }))
  if (by !== 'person') for (const id of new Set(shown.map((a) => home(agents, a.name)))) {
    nodes.push({ id, label: projectName(id), group: by === 'project' ? id : 'all', person: false, hub: by === 'project', runs: shown.filter((a) => home(agents, a.name) === id).map((a) => a.name) })
  }
  for (const p of people) {
    if (!p) continue // registered without an owner
    const handle = /^[a-z0-9.-]+$/.test(p) && (!agents[p] || agents[p].human)
    nodes.push({ id: handle ? p : `~${p}`, label: p, group: by === 'person' ? p : by === 'project' ? 'people' : 'all', person: true, hub: by === 'person', agent: handle ? agents[p] : undefined })
  }
  return { nodes: nodes.sort((a, b) => a.id.localeCompare(b.id)), hidden: bots.length - shown.length }
}

export type Link = { key: string; a: string; b: string; n: number; last: number } // a and b in linkKey order
// The same talk, added up per project: who depends on whom.
export function flows(links: Link[], agents: Record<string, Agent>): Link[] {
  const sum = new Map<string, Link>()
  for (const l of links) {
    const p = home(agents, l.a), q = home(agents, l.b), key = linkKey(p, q), old = sum.get(key), [a, b] = p < q ? [p, q] : [q, p]
    if (p !== q) sum.set(key, { key, a, b, n: (old?.n ?? 0) + l.n, last: Math.max(old?.last ?? 0, l.last) })
  }
  return [...sum.values()]
}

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
