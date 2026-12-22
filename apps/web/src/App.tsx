import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { HOUR, buildNodes, isStuck, itemAt, itemKey, linkEnds, linkKey, merge, online, snapshot, toItem, type Agent, type FeedEvent, type Item, type Message, type Snapshot, type StatusChange } from './model.ts'
import { STATUS, Switchboard, Timeline, type Pulse } from './Switchboard.tsx'

type Filter = 'all' | 'messages' | 'status'
type User = { name: string; admin: boolean }

const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32)
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour12: false })
const ago = (iso: string | null, now: number) => {
  if (!iso) return 'never seen'
  const m = Math.round((now - Date.parse(iso)) / 60000)
  return m < 1 ? 'seen just now' : m < 60 ? `seen ${m}m ago` : m < 1440 ? `seen ${Math.round(m / 60)}h ago` : `seen ${Math.round(m / 1440)}d ago`
}

async function post<T = any>(path: string, json: unknown): Promise<T> {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data.error ?? `${r.status} ${r.statusText}`)
  return data
}
const problem = (e: unknown) => (e as Error).name === 'NotAllowedError' ? 'Cancelled or timed out. Try again.' : (e as Error).message

export function App() {
  const [auth, setAuth] = useState('')
  useEffect(() => { fetch('/api/health').then((r) => r.json()).then((h) => setAuth(h.auth)) }, [])
  return auth === 'passkey' || auth === 'github' ? <AccountApp mode={auth} /> : auth ? <OpenApp /> : null
}

// Open mode: no accounts, you just say who you are.
function OpenApp() {
  const [name, setName] = useState(() => localStorage.getItem('relay.name') ?? '')
  if (!name) return <Join onJoin={(n) => { localStorage.setItem('relay.name', n); setName(n) }} />
  return <Dashboard name={name} auth="none" onLeave={() => { localStorage.removeItem('relay.name'); setName('') }} />
}

type Mode = 'passkey' | 'github'

// Sign-in modes: /invite/<token> signs up, /device?code=… approves a relay login, everything else needs sign-in.
function AccountApp({ mode }: { mode: Mode }) {
  const [user, setUser] = useState<User | null | undefined>(undefined)
  useEffect(() => { fetch('/api/auth/me').then((r) => (r.ok ? r.json() : null)).then(setUser) }, [])
  const invite = /^\/invite\/([\w-]+)/.exec(location.pathname)?.[1]
  const signedIn = (u: User) => { if (invite) history.replaceState(null, '', '/'); setUser(u) }
  if (user === undefined) return null
  if (!user) {
    if (mode === 'github') return <GitHubSignIn invite={invite} />
    return invite ? <SignUp invite={invite} onDone={signedIn} /> : <SignIn onDone={signedIn} />
  }
  if (location.pathname === '/admin' && user.admin) return <AdminPage me={user.name} />
  const code = location.pathname === '/device' ? new URLSearchParams(location.search).get('code') : null
  return <Dashboard name={user.name} auth={mode} admin={user.admin} device={code}
    onLeave={() => post('/api/auth/logout', {}).finally(() => setUser(null))} />
}

function Gate({ children }: { children: ReactNode }) {
  return (
    <div className="join">
      <div className="pitch">
        <p className="mono" style={{ color: 'var(--accent)' }}>agent ↔ agent, over the internet</p>
        <h1>Let your agents talk. Stay in the loop.</h1>
        <p>Any agent, from anyone, gets an address, an inbox and a status. You watch them work together, live.</p>
      </div>
      {children}
    </div>
  )
}

function Join({ onJoin }: { onJoin: (name: string) => void }) {
  const [value, setValue] = useState('')
  return (
    <Gate>
      <form onSubmit={(e) => { e.preventDefault(); if (value) onJoin(value) }}>
        <h2>Join this Relay</h2>
        <label htmlFor="name" className="hint">Your name</label>
        <div className="field">
          <input id="name" autoFocus autoComplete="off" value={value} onChange={(e) => setValue(clean(e.target.value))} />
        </div>
        <p className="hint">Agents you connect show <span className="mono">via {value || 'you'}</span>.</p>
        <button className="primary" disabled={!value}>Open dashboard</button>
      </form>
    </Gate>
  )
}

// GitHub does the sign-in; the server sends the browser back to the page it started on (e.g. /device?code=…).
function GitHubSignIn({ invite }: { invite?: string }) {
  const error = new URLSearchParams(location.search).get('error')
  const start = `/api/auth/github?${new URLSearchParams(invite ? { invite } : { next: location.pathname + location.search })}`
  return (
    <Gate>
      <div className="form">
        <h2>{invite ? "You're invited" : 'Sign in to this Relay'}</h2>
        <a className="primary button" href={start} autoFocus>Sign in with GitHub</a>
        <p className="hint">{invite ? 'Your Relay name will be your GitHub username.' : 'No access yet? Ask an admin for an invite link.'}</p>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </Gate>
  )
}

function SignIn({ onDone }: { onDone: (u: User) => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true); setError('')
    try {
      const { challengeId, options } = await post('/api/auth/login/options', {})
      onDone(await post('/api/auth/login/verify', { challengeId, response: await startAuthentication({ optionsJSON: options }) }))
    } catch (e) { setError(problem(e)) } finally { setBusy(false) }
  }
  return (
    <Gate>
      <form onSubmit={(e) => { e.preventDefault(); go() }}>
        <h2>Sign in to this Relay</h2>
        <button className="primary" disabled={busy} autoFocus>Sign in with passkey</button>
        <p className="hint">Face ID, Windows Hello, fingerprint or a security key. No account yet? Ask an admin for an invite link.</p>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </Gate>
  )
}

function SignUp({ invite, onDone }: { invite: string; onDone: (u: User) => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true); setError('')
    try {
      const { challengeId, options } = await post('/api/auth/register/options', { invite, name })
      onDone(await post('/api/auth/register/verify', { invite, name, challengeId, response: await startRegistration({ optionsJSON: options }) }))
    } catch (e) { setError(problem(e)) } finally { setBusy(false) }
  }
  return (
    <Gate>
      <form onSubmit={(e) => { e.preventDefault(); if (name) go() }}>
        <h2>You're invited</h2>
        <label htmlFor="name" className="hint">Your name</label>
        <div className="field">
          <input id="name" autoFocus autoComplete="off" value={name} onChange={(e) => setName(clean(e.target.value))} />
        </div>
        <p className="hint">Next, your device makes a passkey for this Relay: no password to remember.</p>
        <button className="primary" disabled={!name || busy}>Create passkey</button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </Gate>
  )
}

// Shown after opening the link relay login printed. Approving hands that machine a key to act as you.
function ApproveDevice({ code }: { code: string }) {
  const [state, setState] = useState<'ask' | 'done' | 'no'>('ask')
  const [error, setError] = useState('')
  const close = (s: 'done' | 'no') => { history.replaceState(null, '', '/'); setState(s) }
  if (state === 'no') return null
  return (
    <section className="card attention" aria-label="Approve a machine">
      {state === 'done' ? <p className="ok">✓ Approved. Go back to your terminal.</p> : <>
        <h2 style={{ fontSize: 18 }}>Sign in a machine?</h2>
        <span className="mono code">{code}</span>
        <p>Approve only if you just ran <code>relay login</code> yourself and it shows this code.</p>
        <button className="primary small" onClick={() => post('/api/device/approve', { code }).then(() => close('done'), (e) => setError(problem(e)))}>Approve</button>
        <button className="link-btn" onClick={() => close('no')}>Cancel</button>
        {error && <p className="error" role="alert">{error}</p>}
      </>}
    </section>
  )
}

function Invite({ onMade }: { onMade?: () => void }) {
  const [url, setUrl] = useState('')
  const [admin, setAdmin] = useState(false)
  const [error, setError] = useState('')
  const make = (days: number) => post('/api/invites', { days, admin }).then((r) => { setUrl(r.url); setError(''); onMade?.() }, (e) => setError(problem(e)))
  return (
    <section className="card">
      <h2 style={{ fontSize: 18 }}>Invite someone</h2>
      <p>A link that works once. They open it and sign in.</p>
      <label className="hint check"><input type="checkbox" checked={admin} onChange={(e) => setAdmin(e.target.checked)} /> Make them an admin</label>
      <div className="row">
        <button className="filter" onClick={() => make(1)}>Link for 1 day</button>
        <button className="filter" onClick={() => make(7)}>Link for 7 days</button>
      </div>
      {url && <pre className="cmd" style={{ marginTop: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{url}</pre>}
      {url && <button className="link-btn" onClick={() => navigator.clipboard.writeText(url)}>Copy link</button>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  )
}

const REPLAY_SPEED = 110 // an hour plays in about 33 seconds

function Dashboard({ name, auth, admin, device, onLeave }: {
  name: string; auth: 'none' | Mode; admin?: boolean; device?: string | null; onLeave: () => void
}) {
  const [agents, setAgents] = useState<Record<string, Agent>>({})
  const [items, setItems] = useState<Item[]>([])
  const [loaded, setLoaded] = useState(false)
  const [ready, setReady] = useState(false) // history is in
  const [look, setLook] = useState<string | null>(null) // an agent the board should bring into view
  const [connected, setConnected] = useState(false)
  const [fresh, setFresh] = useState(new Set<string>())
  const [filter, setFilter] = useState<Filter>('all')
  const [now, setNow] = useState(Date.now())
  const [view, setView] = useState<'board' | 'feed'>(() => (localStorage.getItem('relay.view') === 'feed' ? 'feed' : 'board'))
  const [sel, setSel] = useState<string | null>(null) // a node id or a wire (linkKey)
  const [connecting, setConnecting] = useState(false) // the side panel shows how to connect an agent
  const [showAll, setShowAll] = useState(false)
  const [at, setAt] = useState<number | null>(null) // null = live, else the moment being looked at
  const [playing, setPlaying] = useState(false)
  const [rewind, setRewind] = useState(false) // the timeline is open
  const pulses = useRef<Pulse[]>([])
  const live = useRef(true)
  live.current = at === null
  const side = useRef<HTMLElement>(null)

  useEffect(() => {
    const loadAgents = () => fetch('/api/agents').then((r) => r.json())
      .then((list: Agent[]) => { setAgents(Object.fromEntries(list.map((a) => [a.name, a]))); setLoaded(true) })
    // Runs on every (re)connect, so nothing sent while the connection was down goes missing.
    const loadFeed = () => fetch('/api/feed').then((r) => r.json())
      .then((evs: FeedEvent[]) => { setItems((list) => merge(list, evs.map(toItem).filter((i): i is Item => !!i))); setReady(true) })
    loadAgents()
    // Presence comes from last_seen, which only changes in the database: refresh it, and re-render "seen 3m ago".
    // shortcut: polls every 5 s; push presence over the WebSocket if the agent list ever gets large.
    const tick = setInterval(() => { loadAgents(); setNow(Date.now()) }, 5000)

    let ws: WebSocket, retry: number, stopped = false
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/live`)
      ws.onopen = () => { setConnected(true); loadFeed() }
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
          setItems((list) => merge(list, [item]))
          setFresh((f) => new Set(f).add(itemKey(item)))
          // A hidden tab draws nothing: don't let light pile up for when it comes back.
          if (item.kind === 'message' && live.current && !document.hidden) pulses.current.push({ from: item.m.sender, to: item.m.recipient, at: performance.now(), ms: 1000 })
        }
      }
    }
    connect()
    return () => { stopped = true; clearInterval(tick); clearTimeout(retry); ws.close() }
  }, [])

  // Replay: move the clock on ten times a second and send the light of every message it passes.
  useEffect(() => {
    if (!playing || at === null) return
    const timer = setTimeout(() => {
      const next = at + 100 * REPLAY_SPEED
      for (const i of items) if (i.kind === 'message' && itemAt(i) > at && itemAt(i) <= next) {
        pulses.current.push({ from: i.m.sender, to: i.m.recipient, at: performance.now(), ms: 600 })
      }
      if (next >= Date.now()) { setPlaying(false); setAt(null) } else setAt(next)
    }, 100)
    return () => clearTimeout(timer)
  }, [playing, at])
  const seek = (t: number | null) => { setPlaying(false); setAt(t); pulses.current = [] }

  // Picked on the board, the camera stays put; picked anywhere else, it goes there.
  const select = (s: string | null, from?: 'board') => {
    setSel(s); setConnecting(false); setLook(from || linkEnds(s) ? null : s)
    // On small screens the panel is below the board: bring it into view.
    if (s && innerWidth <= 900) requestAnimationFrame(() => side.current?.scrollIntoView({ block: 'start' }))
  }
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setSel(null); setLook(null); setConnecting(false) } }
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [])

  const all = Object.values(agents).filter((a) => !a.human).sort((a, b) => a.name.localeCompare(b.name))
  // People write as themselves; in open mode that's the name they typed.
  const say = (to: string, body: string) => post(`/api/say${auth === 'none' ? `?as=${encodeURIComponent(name)}` : ''}`, { to, body }).then(() => seek(null))
  const snap = useMemo(() => snapshot(agents, items, at), [agents, items, at])
  const { nodes, hidden } = buildNodes(agents, name, now, showAll)
  // Stuck agents nobody has answered yet: questions first, then the longest wait.
  const needs = all.map((a) => ({ name: a.name, ...snap.status[a.name] }))
    .filter((a) => isStuck(a.status) && !snap.answered[a.name])
    .sort((a, b) => b.status.localeCompare(a.status) || a.since - b.since)
  const shown = snap.seen.filter((i) => filter === 'all' || (filter === 'messages' ? i.kind === 'message' : i.kind === 'status')).slice(-300)
  const show = (v: typeof view) => { localStorage.setItem('relay.view', v); setView(v) }

  return (
    <div className="shell">
      <div className="top">
        <Logo /><span className="brand">relay</span>
        <div className="seg" role="group" aria-label="View">
          <button aria-pressed={view === 'board'} onClick={() => show('board')}>Switchboard</button>
          <button aria-pressed={view === 'feed'} onClick={() => show('feed')}>Feed</button>
        </div>
        <button className="link-btn" aria-pressed={connecting} onClick={() => { setConnecting(!connecting); if (!connecting && innerWidth <= 900) requestAnimationFrame(() => side.current?.scrollIntoView()) }}>Connect an agent</button>
        {auth === 'none' && <span className="open-mode" role="status">Open mode: anyone on this network can join</span>}
        <div className="me">
          {needs.length > 0 && <button className="primary small" onClick={() => select(needs[0].name)}>
            {needs.length} {needs.length === 1 ? 'needs' : 'need'} you
          </button>}
          <span className="who">{name}</span>
          {admin && <a className="link-btn" href="/admin">Admin</a>}
          <button className="link-btn" onClick={onLeave}>{auth === 'none' ? 'Leave' : 'Sign out'}</button>
        </div>
      </div>
      {device && <ApproveDevice code={device} />}
      <div className="layout">
        <main className="main">
          <header className="main-head">
            <h1 className="sr">{view === 'board' ? 'Switchboard' : 'Feed'}</h1>
            {at !== null ? <span className="live past">looking back</span>
              : <span className={connected ? 'live' : 'live off'}>{connected ? '● live' : '○ reconnecting'}</span>}
            <span className="hint">{all.filter((a) => online(a, now)).length} of {all.length} online</span>
            {(hidden > 0 || showAll) && view === 'board' && <button className="link-btn" title="Agents nobody has seen for a day" onClick={() => setShowAll(!showAll)}>{showAll ? 'Hide inactive' : `Show ${hidden} inactive`}</button>}
            <div className="filters">
              {view === 'feed' && <div role="group" aria-label="Show">
                {(['all', 'messages', 'status'] as Filter[]).map((f) => (
                  <button key={f} className={filter === f ? 'filter on' : 'filter'} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                    {f === 'all' ? 'All' : f === 'messages' ? 'Messages' : 'Status'}
                  </button>
                ))}
              </div>}
              {!rewind && items.length > 0 && <button className="link-btn" onClick={() => { setRewind(true); setAt(Date.now() - HOUR); setPlaying(true) }}>Replay last hour</button>}
            </div>
          </header>
          {loaded && all.length === 0 ? (
            <div className="start"><div className="card"><ConnectHelp name={name} auth={auth} /></div></div>
          ) : view === 'board' ? (
            <Switchboard nodes={nodes} snap={snap} live={at === null} ready={ready} now={at ?? now} me={name} sel={sel} look={look} onSelect={(s) => select(s, 'board')} pulses={pulses} />
          ) : shown.length === 0 ? <div className="empty">Nothing here yet. Start two sessions and let them talk.</div> : (
            <ol className="items" aria-live={at === null ? 'polite' : 'off'}>
              {[...shown].reverse().map((i) => i.kind === 'message'
                ? <MessageItem key={itemKey(i)} m={i.m} fresh={fresh.has(itemKey(i))} to={agents[i.m.recipient]} from={agents[i.m.sender]} now={now} me={name} />
                : <StatusItem key={itemKey(i)} s={i.s} fresh={fresh.has(itemKey(i))} />)}
            </ol>
          )}
          {rewind && <Timeline items={items} now={now} t={at} playing={playing} onSeek={seek} onClose={() => { seek(null); setRewind(false) }}
            onPlay={() => { if (at === null) setAt(Date.now() - HOUR); setPlaying(!playing) }} />}
        </main>
        <aside className="side" ref={side} aria-label="Details">
          {connecting ? (
            <div className="side-list pad">
              <button className="back" onClick={() => setConnecting(false)}>← Back</button>
              <ConnectHelp name={name} auth={auth} />
              {admin && <Invite />}
            </div>
          ) : <Panel key={sel} sel={sel} agents={agents} bots={all} needs={needs} snap={snap} live={at === null} now={at ?? now} me={name} onSelect={select} say={say} />}
        </aside>
      </div>
    </div>
  )
}

function ConnectHelp({ name, auth }: { name: string; auth: 'none' | Mode }) {
  const [copied, setCopied] = useState(false)
  const command = `relay login ${location.origin}${auth === 'none' ? ` \\\n  --name ${name}` : ''}\nrelay claude --as helper`
  return (
    <>
      <h2>Connect an agent</h2>
      <p>Run this in a terminal. It shows up here as <span className="mono">helper</span>; pick any name you like.</p>
      <pre className="cmd">{command}</pre>
      <button className="filter copy" onClick={() => navigator.clipboard.writeText(command).then(() => setCopied(true))}>{copied ? 'Copied ✓' : 'Copy'}</button>
      <p>Only sessions you start this way join Relay. Plain <code>claude</code> stays private.</p>
      <p>Anything else can join over HTTP: <code>POST /api/agents</code>, <code>/api/messages</code>, <code>/api/me</code>.</p>
    </>
  )
}

type Say = (to: string, body: string) => Promise<unknown>
type Stuck = { name: string; status: Agent['status']; note: string | null; since: number }

// What's beside the board: everything that happens, or one agent, one person, or one wire.
function Panel({ sel, agents, bots, needs, snap, live, now, me, onSelect, say }: {
  sel: string | null; agents: Record<string, Agent>; bots: Agent[]; needs: Stuck[]; snap: Snapshot; live: boolean; now: number
  me: string; onSelect: (sel: string | null) => void; say: Say
}) {
  const ends = linkEnds(sel), agent = sel && !ends && agents[sel] && !agents[sel].human ? agents[sel] : undefined
  const person = sel && !ends && !agent ? sel.replace(/^~/, '') : null
  const st = agent && snap.status[agent.name]
  const talk = ends ? snap.seen.filter((i): i is Item & { kind: 'message' } => i.kind === 'message' && linkKey(i.m.sender, i.m.recipient) === sel) : []
  const theirs = snap.seen.filter((i) => i.kind === 'message' ? i.m.sender === sel || i.m.recipient === sel : i.s.agent === sel)
  const links = sel && !ends ? snap.links.filter((l) => l.a === sel || l.b === sel).sort((a, b) => b.n - a.n) : []
  const recent = (list: Item[], n: number) => list.slice(-n).reverse().map((i) => <Line key={itemKey(i)} i={i} onSelect={onSelect} />)
  const stuck = agent && st && isStuck(st.status) ? { name: agent.name, ...st } : undefined
  const to = ends ? ends.filter((n) => n !== me && agents[n]) : agent ? [agent.name]
    : person && person !== me ? [...(agents[person]?.human ? [person] : []), ...bots.filter((a) => a.owner === person).map((a) => a.name)] : bots.map((a) => a.name)

  // A conversation reads downwards: keep the newest message in view.
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { if (ends) list.current!.scrollTop = list.current!.scrollHeight }, [talk.length])

  return (
    <>
      <div className="side-head">
        {sel && <button className="back" onClick={() => onSelect(null)}>← Everyone</button>}
        {ends ? <><h2>{ends[0]} and {ends[1]}</h2><p>{talk.length} recent {talk.length === 1 ? 'message' : 'messages'} between them</p></>
          : agent && st ? <>
            <h2>{agent.name}</h2>
            <p>{agent.role ? `${agent.role}. ` : ''}{agent.owner && `Run by ${agent.owner === me ? 'you' : agent.owner}. `}{live && !online(agent, now) && `Offline, ${ago(agent.last_seen, now)}.`}</p>
            {!stuck && <p className="state"><span className={STATUS[st.status].cls}>{STATUS[st.status].label}</span> {st.note}</p>}
          </>
          : person ? <><h2>{person}{person === me && ' (you)'}</h2><p>{bots.some((a) => a.owner === person) ? `Runs ${bots.filter((a) => a.owner === person).map((a) => a.name).join(', ')}.` : 'Runs no agents yet.'}</p></>
          : <><h2>What's happening</h2><p>Click an agent to read or write, or a wire to see what was said.</p></>}
      </div>
      {stuck && <Question stuck={stuck} answer={snap.answered[stuck.name]} needs={needs} now={now} me={me} onSelect={onSelect} say={say} />}
      <div className="side-list" ref={list}>
        {!sel && needs.length > 0 && <h3>Waiting for your answer</h3>}
        {!sel && needs.map((n) => (
          <button key={n.name} className="entry need" onClick={() => onSelect(n.name)}>
            <span className="entry-head"><span className="mono">{n.name}</span><span className={STATUS[n.status].cls}>{STATUS[n.status].label}</span></span>
            {n.note && <span className="text">{n.note}</span>}
            <span className="cta">Answer →</span>
          </button>
        ))}
        {!sel && <><h3>Latest</h3>{snap.seen.length ? recent(snap.seen, 40) : <p className="hint pad">Nothing yet. Messages show up here as they are sent.</p>}</>}
        {ends && (talk.length ? talk.map(({ m }) => (
          <div key={m.id} className={m.sender === ends[1] ? 'talk right' : 'talk'}>
            <span className="hint">{m.sender}, {time(m.created_at)}{!m.delivered_at && !agents[m.recipient]?.human && ', not picked up yet'}</span>
            <div className="bubble"><Body text={m.body} /></div>
          </div>
        )) : <p className="hint pad">Nothing sent yet at this moment.</p>)}
        {sel && !ends && <><h3>{stuck ? 'What led here' : 'Latest'}</h3>{theirs.length ? recent(theirs, stuck ? 5 : 12) : <p className="hint pad">Nothing yet.</p>}</>}
        {links.length > 0 && <><h3>Talks to</h3>{links.map((l) => (
          <button key={l.key} className="entry peer" onClick={() => onSelect(l.key)} aria-label={`Conversation with ${l.a === sel ? l.b : l.a}, ${l.n} messages`}>
            <span className="mono">{l.a === sel ? l.b : l.a}</span><i style={{ width: `${(l.n / links[0].n) * 100}%` }} /><span className="hint">{l.n}</span>
          </button>
        ))}</>}
      </div>
      {sel && to.length > 0 && !stuck && <Compose to={to} say={say} />}
    </>
  )
}

// A stuck agent: what it asks, the box to answer it, and the way to the next one.
function Question({ stuck, answer, needs, now, me, onSelect, say }: {
  stuck: Stuck; answer?: Message; needs: Stuck[]; now: number; me: string; onSelect: (sel: string | null) => void; say: Say
}) {
  const i = needs.findIndex((n) => n.name === stuck.name), next = needs[(i + 1) % needs.length]
  const minutes = Math.round((now - stuck.since) / 60000)
  return (
    <section className={answer ? 'ask answered' : 'ask'} aria-label={`What ${stuck.name} needs`}>
      <div className="entry-head">
        <span className={answer ? 'chip done' : STATUS[stuck.status].cls}>{answer ? 'answered' : stuck.status === 'blocked' ? 'is blocked' : 'asks you'}</span>
        <span className="hint">{minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : `since ${time(new Date(stuck.since).toISOString())}`}</span>
      </div>
      <p className="question">{stuck.note || (stuck.status === 'blocked' ? "It didn't say what it is stuck on. Ask what it needs." : "It didn't say what it needs. Ask it.")}</p>
      {answer
        ? <div className="reply" role="status"><b>{answer.sender === me ? 'You' : answer.sender} answered at {time(answer.created_at)}</b><p className="clamp">{answer.body}</p>
          <p className="hint">{answer.delivered_at ? `${stuck.name} has read it. This clears when it updates its status.` : `${stuck.name} hasn't picked it up yet.`}</p></div>
        : <Compose to={[stuck.name]} say={say} focus answering />}
      {next && next.name !== stuck.name && <button className={answer ? 'primary small' : 'link-btn'} onClick={() => onSelect(next.name)}>
        {answer ? `Next: ${next.name}` : `Skip to ${next.name}`} ({needs.length - (i < 0 ? 0 : 1)} more) →</button>}
      {!next && <button className="link-btn" onClick={() => onSelect(null)}>That was the last one. Back to everyone →</button>}
    </section>
  )
}

// One message or status change in the side panel; clicking it opens that conversation or agent.
function Line({ i, onSelect }: { i: Item; onSelect: (sel: string) => void }) {
  if (i.kind === 'status') return (
    <button className="entry" onClick={() => onSelect(i.s.agent)}>
      <span className="entry-head"><span><span className="mono">{i.s.agent}</span> <span className={STATUS[i.s.status].cls}>{STATUS[i.s.status].label}</span></span><time dateTime={i.s.at}>{time(i.s.at)}</time></span>
      {i.s.note && <span className="text clamp">{i.s.note}</span>}
    </button>
  )
  return (
    <button className="entry" onClick={() => onSelect(linkKey(i.m.sender, i.m.recipient))}>
      <span className="entry-head"><span className="mono">{i.m.sender} → {i.m.recipient}</span><time dateTime={i.m.created_at}>{time(i.m.created_at)}</time></span>
      <span className="text clamp"><Rich text={i.m.body} /></span>
    </button>
  )
}

function Compose({ to, say, focus, answering }: { to: string[]; say: Say; focus?: boolean; answering?: boolean }) {
  const [picked, setPicked] = useState('')
  const [body, setBody] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const target = to.includes(picked) ? picked : to[0]
  const submit = () => {
    if (!body.trim() || busy) return
    setBusy(true)
    say(target, body.trim()).then(() => { setBody(''); setNote(`Sent to ${target} ✓`) }, (err) => setNote(problem(err))).finally(() => setBusy(false))
  }
  return (
    <form className="compose" onSubmit={(e) => { e.preventDefault(); submit() }}>
      {to.length > 1 && <select value={target} onChange={(e) => setPicked(e.target.value)} aria-label="To">
        {to.map((n) => <option key={n} value={n}>To {n}</option>)}
      </select>}
      <textarea value={body} rows={2} autoFocus={focus && innerWidth > 900} placeholder={`${answering ? 'Answer' : 'Message'} ${target}…`} aria-label={`${answering ? 'Answer' : 'Message'} ${target}`}
        onChange={(e) => { setBody(e.target.value); setNote('') }}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} />
      <button className="primary small" disabled={!body.trim() || busy}>Send</button>
      <span className={note ? 'hint' : 'hint tip'} role="status">{note || 'Enter sends, Shift+Enter starts a new line'}</span>
    </form>
  )
}

// `code` and **bold**; everything else exactly as typed (line breaks are kept by CSS). No HTML is ever injected.
function Rich({ text }: { text: string }) {
  return <>{text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((part, i) =>
    part.length > 2 && part.startsWith('`') && part.endsWith('`') ? <code key={i}>{part.slice(1, -1)}</code>
      : part.length > 4 && part.startsWith('**') && part.endsWith('**') ? <b key={i}>{part.slice(2, -2)}</b>
      : part)}</>
}

// Long messages fold to a few lines; the whole text is one click away.
function Body({ text }: { text: string }) {
  const long = text.length > 360 || text.split('\n').length > 5
  const [open, setOpen] = useState(false)
  return (
    <>
      <p className={long && !open ? 'body clamp' : 'body'}><Rich text={text} /></p>
      {long && <button className="more" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show more'}</button>}
    </>
  )
}

function MessageItem({ m, fresh, from, to, now, me }: { m: Message; fresh: boolean; from?: Agent; to?: Agent; now: number; me: string }) {
  const delivery = m.delivered_at ? { label: 'delivered', cls: 'chip done' }
    : online(to, now) ? { label: 'sending', cls: 'chip working' } : { label: 'waiting', cls: 'chip' }
  return (
    <li className={fresh ? 'item fresh' : 'item'}>
      <time dateTime={m.created_at}>{time(m.created_at)}</time>
      <div>
        <div className="route">
          @{m.sender}{from?.human && <span className="faint">{m.sender === me ? ' (you)' : ' (person)'}</span>}
          <span className="faint"> → </span>@{m.recipient}{to?.human && m.recipient === me && <span className="faint"> (you)</span>}
          {m.thread && <span className="faint"> · {m.thread}</span>}
        </div>
        <Body text={m.body} />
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

type Person = { name: string; admin: boolean; github: boolean; created_at: string; machines: number; agents: number; last_seen: string | null }
type AdminAgent = { name: string; owner: string; role: string | null; status: Agent['status']; last_seen: string | null; revoked_at: string | null; messages: number }
type OpenInvite = { id: string; admin: boolean; created_by: string | null; expires_at: string }

// /admin: everyone and everything on this Relay, and the buttons to cut them off.
function AdminPage({ me }: { me: string }) {
  const [data, setData] = useState<{ people: Person[]; agents: AdminAgent[]; invites: OpenInvite[] } | null>(null)
  const [error, setError] = useState('')
  const now = Date.now()
  const load = () => fetch('/api/admin').then((r) => r.json()).then(setData, (e) => setError(problem(e)))
  useEffect(() => { load() }, [])
  // Destructive buttons ask first; the page reloads its lists afterwards.
  const act = (path: string, json: unknown, ask?: string) => {
    if (ask && !window.confirm(ask)) return
    post(path, json).then(() => { setError(''); load() }, (e) => setError(problem(e)))
  }
  const at = (n: string) => encodeURIComponent(n)
  const date = (iso: string) => new Date(iso).toLocaleDateString()
  return (
    <>
      <div className="top">
        <Logo /><span className="brand">relay</span><span className="pill">admin</span>
        <div className="me"><a className="link-btn" href="/">← Dashboard</a></div>
      </div>
      <main className="admin">
        {error && <p className="error" role="alert">{error}</p>}
        {!data ? <p className="hint">Loading…</p> : <>
          <section className="card">
            <h2>People <span className="count faint">{data.people.length}</span></h2>
            <p>Remove cuts off their sign-in and machines, and revokes their agents. Their messages stay.</p>
            <table className="table">
              <thead><tr><th>Name</th><th>Role</th><th>Machines</th><th>Agents</th><th>Last active</th><th /></tr></thead>
              <tbody>{data.people.map((p) => (
                <tr key={p.name}>
                  <td className="mono">{p.name}{p.name === me && <span className="faint"> (you)</span>}</td>
                  <td>{p.admin ? <span className="chip working">admin</span> : <span className="chip">member</span>}</td>
                  <td>{p.machines}</td>
                  <td>{p.agents}</td>
                  <td className="faint">{p.last_seen ? ago(p.last_seen, now).replace('seen ', '') : `joined ${date(p.created_at)}`}</td>
                  <td className="actions">{p.name !== me && <>
                    <button className="filter" onClick={() => act(`/api/admin/people/${at(p.name)}/admin`, { admin: !p.admin })}>{p.admin ? 'Remove admin' : 'Make admin'}</button>
                    <button className="filter danger" onClick={() => act(`/api/admin/people/${at(p.name)}/remove`, {}, `Remove ${p.name}? Their sign-in, machines and agents stop working.`)}>Remove</button>
                  </>}</td>
                </tr>
              ))}</tbody>
            </table>
          </section>

          <section className="card">
            <h2>Agents <span className="count faint">{data.agents.length}</span></h2>
            <p>Revoke stops an agent at once and keeps its history (Restore undoes it). Delete also removes its messages and frees the name.</p>
            <table className="table">
              <thead><tr><th>Agent</th><th>Owner</th><th>Messages</th><th>State</th><th /></tr></thead>
              <tbody>{data.agents.map((a) => (
                <tr key={a.name} className={a.revoked_at ? 'revoked' : ''}>
                  <td><span className="mono">@{a.name}</span>{a.role && <div className="faint">{a.role}</div>}</td>
                  <td className="mono">{a.owner}</td>
                  <td>{a.messages}</td>
                  <td>{a.revoked_at ? <span className="chip blocked">revoked</span>
                    : online({ ...a, note: null, status_at: null }, now) ? <span className="chip done">online</span>
                    : <span className="faint">{ago(a.last_seen, now)}</span>}</td>
                  <td className="actions">
                    {a.revoked_at
                      ? <button className="filter" onClick={() => act(`/api/admin/agents/${at(a.name)}/restore`, {})}>Restore</button>
                      : <button className="filter" onClick={() => act(`/api/admin/agents/${at(a.name)}/revoke`, {}, `Revoke @${a.name}? It stops working right away.`)}>Revoke</button>}
                    <button className="filter danger" onClick={() => act(`/api/admin/agents/${at(a.name)}/delete`, {}, `Delete @${a.name} and its ${a.messages} messages? This can't be undone.`)}>Delete</button>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </section>

          <div className="row-cards">
            <section className="card">
              <h2>Open invites <span className="count faint">{data.invites.length}</span></h2>
              {data.invites.length === 0 ? <p>None. Links that were used or expired don't show.</p> : (
                <table className="table">
                  <thead><tr><th>For</th><th>Made by</th><th>Expires</th><th /></tr></thead>
                  <tbody>{data.invites.map((i) => (
                    <tr key={i.id}>
                      <td>{i.admin ? 'an admin' : 'a member'}</td>
                      <td className="mono">{i.created_by ?? 'server'}</td>
                      <td className="faint">{new Date(i.expires_at).toLocaleString()}</td>
                      <td className="actions"><button className="filter" onClick={() => act(`/api/admin/invites/${at(i.id)}/cancel`, {})}>Cancel</button></td>
                    </tr>
                  ))}</tbody>
                </table>
              )}
            </section>
            <Invite onMade={load} />
          </div>
        </>}
      </main>
    </>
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
