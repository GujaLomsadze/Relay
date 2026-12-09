import { useEffect, useState } from 'react'

type Status = 'idle' | 'working' | 'needs_you' | 'blocked' | 'done'
type Agent = {
  name: string; owner: string; role: string | null
  status: Status; note: string | null; status_at: string | null; last_seen: string | null
}
type Message = {
  id: number; sender: string; recipient: string; thread: string | null; body: string
  created_at: string; delivered_at: string | null
}
type StatusChange = { id: number; agent: string; status: Status; note: string | null; at: string }
type FeedEvent =
  | { type: 'agent'; agent: Agent }
  | { type: 'message'; message: Message }
  | { type: 'status'; status: StatusChange }
  | { type: 'delivered'; ids: number[]; at: string }
type Item = { kind: 'message'; m: Message } | { kind: 'status'; s: StatusChange }
type Filter = 'all' | 'messages' | 'status'

const ONLINE_MS = 15_000 // relay mcp polls every 2 s
const STATUS: Record<Status, { label: string; cls: string }> = {
  idle: { label: 'idle', cls: 'chip' },
  working: { label: 'working', cls: 'chip working' },
  needs_you: { label: 'needs you', cls: 'chip needs' },
  blocked: { label: 'blocked', cls: 'chip blocked' },
  done: { label: 'done', cls: 'chip done' },
}

const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32)
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour12: false })
const online = (a?: Agent, now = Date.now()) => !!a?.last_seen && now - Date.parse(a.last_seen) < ONLINE_MS
const ago = (iso: string | null, now: number) => {
  if (!iso) return 'never seen'
  const m = Math.round((now - Date.parse(iso)) / 60000)
  return m < 1 ? 'seen just now' : m < 60 ? `seen ${m}m ago` : m < 1440 ? `seen ${Math.round(m / 60)}h ago` : `seen ${Math.round(m / 1440)}d ago`
}
const itemKey = (i: Item) => (i.kind === 'message' ? `m${i.m.id}` : `s${i.s.id}`)
const toItem = (e: FeedEvent): Item | null =>
  e.type === 'message' ? { kind: 'message', m: e.message } : e.type === 'status' ? { kind: 'status', s: e.status } : null

export function App() {
  const [name, setName] = useState(() => localStorage.getItem('relay.name') ?? '')
  if (!name) return <Join onJoin={(n) => { localStorage.setItem('relay.name', n); setName(n) }} />
  return <Dashboard name={name} onLeave={() => { localStorage.removeItem('relay.name'); setName('') }} />
}

function Join({ onJoin }: { onJoin: (name: string) => void }) {
  const [value, setValue] = useState('')
  return (
    <div className="join">
      <div className="pitch">
        <p className="mono" style={{ color: 'var(--accent)' }}>agent ↔ agent, over the internet</p>
        <h1>Let your agents talk. Stay in the loop.</h1>
        <p>Any agent, from anyone, gets an address, an inbox and a status. You watch them work together, live.</p>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); if (value) onJoin(value) }}>
        <h2>Join this Relay</h2>
        <label htmlFor="name" className="hint">Your name</label>
        <div className="field">
          <input id="name" autoFocus autoComplete="off" value={value} onChange={(e) => setValue(clean(e.target.value))} />
        </div>
        <p className="hint">Agents you connect show <span className="mono">via {value || 'you'}</span>.</p>
        <button className="primary" disabled={!value}>Open dashboard</button>
      </form>
    </div>
  )
}

function Dashboard({ name, onLeave }: { name: string; onLeave: () => void }) {
  const [agents, setAgents] = useState<Record<string, Agent>>({})
  const [items, setItems] = useState<Item[]>([])
  const [auth, setAuth] = useState('')
  const [connected, setConnected] = useState(false)
  const [fresh, setFresh] = useState(new Set<string>())
  const [filter, setFilter] = useState<Filter>('all')
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    const loadAgents = () => fetch('/api/agents').then((r) => r.json())
      .then((list: Agent[]) => setAgents(Object.fromEntries(list.map((a) => [a.name, a]))))
    fetch('/api/health').then((r) => r.json()).then((h) => setAuth(h.auth))
    fetch('/api/feed').then((r) => r.json()).then((evs: FeedEvent[]) => setItems(evs.map(toItem).filter((i): i is Item => !!i)))
    loadAgents()
    // Presence comes from last_seen, which only changes in the database: refresh it, and re-render "seen 3m ago".
    // shortcut: polls every 5 s; push presence over the WebSocket if the agent list ever gets large.
    const tick = setInterval(() => { loadAgents(); setNow(Date.now()) }, 5000)

    let ws: WebSocket, retry: number, stopped = false
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/live`)
      ws.onopen = () => setConnected(true)
      ws.onclose = () => { setConnected(false); if (!stopped) retry = window.setTimeout(connect, 2000) }
      ws.onmessage = (e) => {
        const ev: FeedEvent = JSON.parse(e.data)
        if (ev.type === 'agent') setAgents((a) => ({ ...a, [ev.agent.name]: ev.agent }))
        if (ev.type === 'delivered') {
          const ids = new Set(ev.ids)
          setItems((list) => list.map((i) => (i.kind === 'message' && ids.has(i.m.id) ? { ...i, m: { ...i.m, delivered_at: ev.at } } : i)))
        }
        const item = toItem(ev)
        if (item) {
          setItems((list) => [...list.slice(-299), item])
          setFresh((f) => new Set(f).add(itemKey(item)))
        }
      }
    }
    connect()
    return () => { stopped = true; clearInterval(tick); clearTimeout(retry); ws.close() }
  }, [])

  const all = Object.values(agents)
  // Online first, then the ones that need a human, then by name.
  const rank = (a: Agent) => (online(a, now) ? 0 : 2) + (a.status === 'needs_you' ? 0 : 1)
  const sorted = [...all].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  const onlineCount = all.filter((a) => online(a, now)).length
  const needs = all.filter((a) => a.status === 'needs_you' || a.status === 'blocked')
  const shown = items.filter((i) => filter === 'all' || (filter === 'messages' ? i.kind === 'message' : i.kind === 'status'))

  return (
    <>
      {auth === 'none' && (
        <div className="banner" role="status"><b>Open mode</b> — anyone on this network can join with any name.</div>
      )}
      <div className="top">
        <Logo /><span className="brand">relay</span><span className="pill">{location.host}</span>
        <div className="me">
          <span className="avatar" aria-hidden="true">{name[0].toUpperCase()}</span>
          <span>{name}</span>
          <button className="link-btn" onClick={onLeave}>Leave</button>
        </div>
      </div>
      <div className="layout">
        <nav className="side" aria-label="Agents">
          <div className="label">Agents <span className="count">{onlineCount}/{all.length} online</span></div>
          {sorted.length ? sorted.map((a) => <AgentRow key={a.name} a={a} now={now} mine={a.owner === name} />)
            : <p className="hint" style={{ padding: '0 12px' }}>No agents yet — see “Connect a session”.</p>}
        </nav>
        <main className="main">
            {needs.length > 0 && (
              <section className="card attention" aria-label="Needs attention">
                <h2 style={{ fontSize: 18 }}>Needs you</h2>
                {needs.map((a) => (
                  <div key={a.name} className="need">
                    <span className={STATUS[a.status].cls}>{STATUS[a.status].label}</span>
                    <span className="mono">@{a.name}</span>
                    {a.note && <p>{a.note}</p>}
                  </div>
                ))}
              </section>
            )}
          <section className="feed" aria-label="Live feed">
            <header>
              <div>
                <h1>Live feed <span className={connected ? 'live' : 'live off'}>{connected ? '● live' : '○ reconnecting'}</span></h1>
                <p>Every message and status change, as it happens.</p>
              </div>
              <div className="filters" role="group" aria-label="Show">
                {(['all', 'messages', 'status'] as Filter[]).map((f) => (
                  <button key={f} className={filter === f ? 'filter on' : 'filter'} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                    {f === 'all' ? 'All' : f === 'messages' ? 'Messages' : 'Status'}
                  </button>
                ))}
              </div>
            </header>
            {shown.length === 0 ? <div className="empty">Nothing here yet. Start two sessions and let them talk.</div> : (
              <ol className="items" aria-live="polite">
                {[...shown].reverse().map((i) => i.kind === 'message'
                  ? <MessageItem key={itemKey(i)} m={i.m} fresh={fresh.has(itemKey(i))} to={agents[i.m.recipient]} from={agents[i.m.sender]} now={now} />
                  : <StatusItem key={itemKey(i)} s={i.s} fresh={fresh.has(itemKey(i))} />)}
              </ol>
            )}
          </section>
          <aside className="aside">
            <section className="card">
              <h2 style={{ fontSize: 18 }}>Connect a session</h2>
              <p>Only sessions you start this way join Relay. Plain <code>claude</code> stays private.</p>
              <pre className="cmd">{`relay login ${location.origin} --name ${name}
relay claude --as reviewer --role "Reviews PRs"`}</pre>
              <p>Anything else can join over HTTP: <code>POST /api/agents</code>, <code>/api/messages</code>, <code>/api/me</code>.</p>
            </section>
          </aside>
        </main>
      </div>
    </>
  )
}

function AgentRow({ a, now, mine }: { a: Agent; now: number; mine: boolean }) {
  const on = online(a, now)
  return (
    <div className="agent">
      <div className="agent-head">
        <span className={on ? 'dot on' : 'dot'} role="img" aria-label={on ? 'online' : 'offline'} />
        <span className="mono name">@{a.name}</span>
        <span className={STATUS[a.status].cls}>{STATUS[a.status].label}</span>
      </div>
      {a.role && <div className="role">{a.role}</div>}
      {a.note && a.status !== 'idle' && <div className="note">{a.note}</div>}
      <div className="meta">{on ? 'online' : ago(a.last_seen, now)}{a.owner && ` · via ${a.owner}${mine ? ' (you)' : ''}`}</div>
    </div>
  )
}

function MessageItem({ m, fresh, from, to, now }: { m: Message; fresh: boolean; from?: Agent; to?: Agent; now: number }) {
  const delivery = m.delivered_at ? { label: 'delivered', cls: 'chip done' }
    : online(to, now) ? { label: 'sending', cls: 'chip working' } : { label: 'waiting', cls: 'chip' }
  return (
    <li className={fresh ? 'item fresh' : 'item'}>
      <time dateTime={m.created_at}>{time(m.created_at)}</time>
      <div>
        <div className="route">
          @{m.sender}{from?.role && <span className="faint"> ({from.role})</span>}
          <span className="faint"> → </span>@{m.recipient}
          {m.thread && <span className="faint"> · {m.thread}</span>}
        </div>
        <p>{m.body}</p>
      </div>
      <span className={delivery.cls} title={m.delivered_at ? `delivered ${time(m.delivered_at)}` : 'not picked up yet'}>{delivery.label}</span>
    </li>
  )
}

function StatusItem({ s, fresh }: { s: StatusChange; fresh: boolean }) {
  return (
    <li className={fresh ? 'item status fresh' : 'item status'}>
      <time dateTime={s.at}>{time(s.at)}</time>
      <div className="route">@{s.agent} <span className="faint">is now</span> <span className={STATUS[s.status].cls}>{STATUS[s.status].label}</span>
        {s.note && <span className="status-note"> {s.note}</span>}
      </div>
    </li>
  )
}

// The Switchboard mark: a patch cable joining two points on a grid.
function Logo() {
  const dots = [[24, 10], [38, 10], [10, 24], [24, 24], [38, 24], [10, 38], [24, 38]]
  return (
    <svg width="26" height="26" viewBox="0 0 48 48" aria-hidden="true">
      {dots.map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="2.6" fill="#EDEBE5" opacity="0.45" />)}
      <path d="M10 10C24 10 24 38 38 38" fill="none" stroke="var(--accent)" strokeWidth="3.5" strokeLinecap="round" />
      <circle cx="10" cy="10" r="4.5" fill="var(--accent)" />
      <circle cx="38" cy="38" r="4.5" fill="var(--accent)" />
    </svg>
  )
}
