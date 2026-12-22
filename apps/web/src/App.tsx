import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'

import { Feed } from './Feed.tsx'
import { Messenger, type Stuck } from './Messenger.tsx'
import { HOUR, buildNodes, faces, flows, home, isProject, isStuck, itemAt, itemKey, linkEnds, linkKey, merge, online, scope, snapshot, tints, toItem, type Agent, type By, type FeedEvent, type Item } from './model.ts'
import type { Shape } from './layout.ts'
import { Switchboard, Timeline, type Pulse } from './Switchboard.tsx'
import { ago, problem } from './text.ts'
import { FACES, Face, Who } from './Who.tsx'

type User = { name: string; admin: boolean }

const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+/, '').slice(0, 32)
// Signed out meanwhile (expired, or removed by an admin): start over at the sign-in page.
async function get(path: string) {
  const r = await fetch(path)
  if (r.status === 401) location.reload()
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`)
  return r.json()
}

async function post<T = any>(path: string, json: unknown): Promise<T> {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data.error ?? `${r.status} ${r.statusText}`)
  return data
}

export function App() {
  const [auth, setAuth] = useState('')
  const [away, setAway] = useState(false)
  useEffect(() => {
    let timer: number
    const ask = () => get('/api/health').then((h) => setAuth(h.auth), () => { setAway(true); timer = window.setTimeout(ask, 2000) })
    ask()
    return () => clearTimeout(timer)
  }, [])
  return auth === 'passkey' || auth === 'github' ? <AccountApp mode={auth} /> : auth ? <OpenApp /> : away ? <p className="empty" role="status">Relay isn't answering. Trying again…</p> : null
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
const VIEWS = { project: 'By project', person: 'By person', overview: 'Overview', feed: 'Feed' }
type View = keyof typeof VIEWS
const SHAPES: Record<Shape, string> = { rooms: 'Floor plan', columns: 'Columns', circles: 'Circles' }

// The drawer beside the board: drag its edge, widen it so list and chat sit side by side, or put it away. Remembered on this device.
const SLIM = 320, WIDE = 860 // the list joins the chat from 760 up (styles.css)
function useDrawer() {
  const usual = () => (innerWidth <= 1280 ? 350 : 404), room = () => Math.max(SLIM, innerWidth - 380)
  const [width, setWidth] = useState(() => Number(localStorage.getItem('relay.drawer')) || usual())
  const [shut, setShut] = useState(() => localStorage.getItem('relay.drawer-shut') === '1')
  const size = (w: number) => { const next = Math.round(Math.min(room(), Math.max(SLIM, w))); setWidth(next); localStorage.setItem('relay.drawer', String(next)) }
  const close = (yes: boolean) => { setShut(yes); localStorage.setItem('relay.drawer-shut', yes ? '1' : '') }
  const wide = width >= 760
  const edge = {
    role: 'separator', tabIndex: 0, 'aria-orientation': 'vertical', 'aria-label': 'Width of the conversations', 'aria-valuenow': width, 'aria-valuemin': SLIM, 'aria-valuemax': room(), title: 'Drag to resize, double-click to reset',
    onPointerDown: (e: ReactPointerEvent) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId) },
    onPointerMove: (e: ReactPointerEvent) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) size(innerWidth - e.clientX) },
    onDoubleClick: () => size(usual()),
    onKeyDown: (e: React.KeyboardEvent) => { const by = { ArrowLeft: 40, ArrowRight: -40 }[e.key]; if (by) { e.preventDefault(); size(width + by) } },
  } as const
  return { width, shut, close, wide, edge, widen: () => size(wide ? usual() : WIDE) }
}

function Dashboard({ name, auth, admin, device, onLeave }: {
  name: string; auth: 'none' | Mode; admin?: boolean; device?: string | null; onLeave: () => void
}) {
  const [agents, setAgents] = useState<Record<string, Agent>>({})
  const [items, setItems] = useState<Item[]>([])
  const [project, setProject] = useState(() => localStorage.getItem('relay.project')) // null = all of them
  const [read, setRead] = useState<Record<string, number>>({}) // the last message seen per conversation; '' = when the page opened
  const [loaded, setLoaded] = useState(false)
  const [ready, setReady] = useState(false) // history is in
  const [look, setLook] = useState<string | null>(null) // an agent the board should bring into view
  const [connected, setConnected] = useState(false)
  const [fresh, setFresh] = useState(new Set<string>())
  const [now, setNow] = useState(Date.now())
  const [picked, setPicked] = useState(() => localStorage.getItem('relay.view') ?? '')
  const drawer = useDrawer()
  const [shapes, setShapes] = useState(() => ({ project: localStorage.getItem('relay.layout.project'), person: localStorage.getItem('relay.layout.person') }))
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
    const loadAgents = () => get('/api/agents')
      .then((list: Agent[]) => { setAgents(Object.fromEntries(list.map((a) => [a.name, a]))); setLoaded(true) }).catch(() => {}) // away for a moment: the next round tries again
    // Runs on every (re)connect, so nothing sent while the connection was down goes missing.
    const loadFeed = () => get('/api/feed')
      .then((evs: FeedEvent[]) => { setItems((list) => merge(list, evs.map(toItem).filter((i): i is Item => !!i))); setReady(true)
        setRead((r) => ('' in r ? r : { '': Math.max(0, ...evs.map((e) => (e.type === 'message' ? e.message.id : 0))) })) }).catch(() => {})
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
    const partner = linkEnds(s)?.includes(name) && linkEnds(s)!.find((n) => n !== name)
    if (partner && agents[partner] && !agents[partner].human) s = partner // your wire to an agent is your chat with it
    setSel(s); setConnecting(false); setLook(from || linkEnds(s) ? null : s)
    if (s) drawer.close(false)
    // On small screens the panel is below the board: bring it into view.
    if (s && innerWidth <= 900) requestAnimationFrame(() => side.current?.scrollIntoView({ block: 'start' }))
  }
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setSel(null); setLook(null); setConnecting(false) } }
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [])

  const everyone = Object.values(agents).filter((a) => !a.human)
  const projects = [...new Set(everyone.flatMap((a) => a.project ?? []))].sort()
  const current = project && projects.includes(project) ? project : null // a project that is gone shows everything
  const pickProject = (p: string) => { localStorage.setItem('relay.project', p); setProject(p); setSel(null); setLook(null) }
  // From here on, only the picked project.
  const here = useMemo(() => scope(agents, items, current), [agents, items, current])
  const all = Object.values(here.agents).filter((a) => !a.human)
  // Without projects there is only one way to arrange things, and an overview needs at least two.
  const views = (Object.keys(VIEWS) as View[]).filter((v) => v === 'feed' || v === 'person' || projects.length > (v === 'overview' ? 1 : 0))
  const view = views.find((v) => v === picked) ?? views[0], by: By = view === 'feed' ? 'person' : view
  // By project and by person each remember their own layout; the overview has only one.
  const saved = by === 'overview' ? null : shapes[by], shape: Shape = by === 'overview' ? 'circles' : saved && saved in SHAPES ? saved as Shape : by === 'project' ? 'rooms' : 'circles'
  const pickShape = (s: string) => { if (by !== 'overview') { localStorage.setItem(`relay.layout.${by}`, s); setShapes({ ...shapes, [by]: s }) } }
  const who = useMemo(() => ({ agents, me: name, by, tint: tints(agents, name), face: faces(agents, name, FACES) }), [agents, name, by])
  // People write as themselves; in open mode that's the name they typed.
  const say = (to: string, body: string) => post(`/api/say${auth === 'none' ? `?as=${encodeURIComponent(name)}` : ''}`, { to, body }).then(() => seek(null))
  const snap = useMemo(() => snapshot(here.agents, here.items, at), [here, at])
  const { nodes, hidden } = buildNodes(here.agents, name, now, showAll, by)
  // The overview draws projects, so agents and wires there stand for the project they are in.
  const homeOf = useMemo(() => (by === 'overview' ? (id: string) => home(agents, id) : (id: string) => id), [agents, by])
  const drawn = useMemo(() => (by === 'overview' ? { ...snap, links: flows(snap.links, agents) } : snap), [snap, agents, by])
  const ends = linkEnds(sel), onBoard = ends && homeOf(ends[0]) !== homeOf(ends[1]) ? linkKey(homeOf(ends[0]), homeOf(ends[1])) : sel && homeOf(ends ? ends[0] : sel)
  const people = buildNodes(here.agents, name, now, showAll).nodes.filter((n) => n.person).sort((a, b) => Number(b.label === name) - Number(a.label === name))
  // Stuck agents nobody has answered yet: questions first, then the longest wait. Yours (or nobody's) wait for you.
  const needs: Stuck[] = all.map((a) => ({ name: a.name, mine: !a.owner || a.owner === name, ...snap.status[a.name] }))
    .filter((a) => isStuck(a.status) && !snap.answered[a.name])
    .sort((a, b) => b.status.localeCompare(a.status) || a.since - b.since)
  const mine = needs.filter((n) => n.mine), next = mine[(mine.findIndex((n) => n.name === sel) + 1) % mine.length]
  const show = (v: View) => { localStorage.setItem('relay.view', v); setPicked(v); setLook(null) }

  // The open conversation counts as read, also while it goes on.
  const open = ends ? (ends.some(isProject) ? null : sel!) : sel && agents[sel] && !agents[sel].human ? linkKey(name, sel) : null
  const lastOpen = open ? here.items.findLast((i) => i.kind === 'message' && linkKey(i.m.sender, i.m.recipient) === open) : undefined
  const lastId = lastOpen?.kind === 'message' ? lastOpen.m.id : 0
  useEffect(() => { if (open && lastId) setRead((r) => ({ ...r, [open]: lastId })) }, [open, lastId])

  return (
    <Who value={who}>
    <div className="shell">
      <div className="top">
        <Logo /><span className="brand">relay</span>
        {projects.length > 0 && <select className="project" aria-label="Project" value={current ?? ''} onChange={(e) => pickProject(e.target.value)}>
          <option value="">All projects</option>
          {projects.map((p) => <option key={p}>{p}</option>)}
        </select>}
        <div className="seg" role="group" aria-label="View">
          {views.map((v) => <button key={v} aria-pressed={view === v} onClick={() => show(v)}>{VIEWS[v]}</button>)}
        </div>
        <button className="link-btn" aria-pressed={connecting} onClick={() => { setConnecting(!connecting); drawer.close(false); if (!connecting && innerWidth <= 900) requestAnimationFrame(() => side.current?.scrollIntoView()) }}>Connect an agent</button>
        {auth === 'none' && <span className="open-mode" role="status">Open mode: anyone on this network can join</span>}
        <div className="me">
          {mine.length > 0 && <button className="primary small" onClick={() => select(next.name)}>
            {mine.length} {mine.length === 1 ? 'needs' : 'need'} you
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
            <h1 className="sr">{VIEWS[view]}</h1>
            {at !== null ? <span className="live past">looking back</span>
              : <span className={connected ? 'live' : 'live off'}>{connected ? '● live' : '○ reconnecting'}</span>}
            <span className="hint">{all.filter((a) => online(a, now)).length} of {all.length} online</span>
            {(hidden > 0 || showAll) && view !== 'feed' && <button className="link-btn" title="Agents nobody has seen for a day" onClick={() => setShowAll(!showAll)}>{showAll ? 'Hide inactive' : `Show ${hidden} inactive`}</button>}
            {people.length > 1 && <div className="people" role="group" aria-label="Whose agents">
              <button aria-pressed={!people.some((p) => p.id === sel)} onClick={() => select(null)}>Everyone</button>
              {people.map((p) => <button key={p.id} aria-pressed={sel === p.id} style={{ '--t': who.tint[p.label] } as CSSProperties} onClick={() => select(p.id, 'board')}><span className="badge"><Face who={p.label} /></span>{p.label === name ? 'you' : p.label}</button>)}
            </div>}
            <div className="filters">
              {view !== 'feed' && by !== 'overview' && all.length > 0 && <select className="project layout-pick" aria-label="Layout" title="Layout" value={shape} onChange={(e) => pickShape(e.target.value)}>
                {Object.entries(SHAPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>}
              {!rewind && items.length > 0 && <button className="link-btn" onClick={() => { setRewind(true); setAt(Date.now() - HOUR); setPlaying(true) }}>Replay last hour</button>}
              {drawer.shut && <button className="filter show-side" onClick={() => drawer.close(false)}>Conversations</button>}
            </div>
          </header>
          {loaded && all.length === 0 ? (
            <div className="start"><div className="card"><ConnectHelp name={name} auth={auth} /></div></div>
          ) : view !== 'feed' ? (
            <Switchboard nodes={nodes} snap={drawn} live={at === null} ready={ready} now={at ?? now} home={homeOf} shape={shape} projects={!current} sel={onBoard} look={look && homeOf(look)} onSelect={(s) => select(s, 'board')} pulses={pulses} />
          ) : <Feed seen={snap.seen} person={people.find((p) => p.id === sel)?.label} fresh={fresh} live={at === null} now={now} projects={!current} onSelect={select} />}
          {rewind && <Timeline items={here.items} now={now} t={at} playing={playing} onSeek={seek} onClose={() => { seek(null); setRewind(false) }}
            onPlay={() => { if (at === null) setAt(Date.now() - HOUR); setPlaying(!playing) }} />}
        </main>
        <aside className={drawer.shut ? 'side shut' : 'side'} ref={side} aria-label="Conversations" style={{ '--drawer': `${drawer.width}px` } as CSSProperties}>
          <div className="edge" {...drawer.edge} />
          <div className="drawer-tools">
            <button aria-pressed={drawer.wide} title={drawer.wide ? 'Make narrower' : 'Make wider'} aria-label={drawer.wide ? 'Make narrower' : 'Make wider'} onClick={drawer.widen}><svg viewBox="0 0 16 16" aria-hidden="true"><path d={drawer.wide ? 'M2 8h5M4.5 5.5 7 8l-2.5 2.5M14 8H9M11.5 5.5 9 8l2.5 2.5' : 'M7 8H2M4.5 5.5 2 8l2.5 2.5M9 8h5M11.5 5.5 14 8l-2.5 2.5'} /></svg></button>
            <button title="Hide" aria-label="Hide conversations" onClick={() => drawer.close(true)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3l5 5-5 5M12.5 3v10" /></svg></button>
          </div>
          {connecting ? (
            <div className="side-list pad">
              <button className="back" onClick={() => setConnecting(false)}>← Back</button>
              <ConnectHelp name={name} auth={auth} />
              {admin && <Invite />}
            </div>
          ) : <Messenger sel={sel} needs={needs} snap={snap} live={at === null} now={at ?? now} read={read} onSelect={select} say={say} />}
        </aside>
      </div>
    </div>
    </Who>
  )
}

function ConnectHelp({ name, auth }: { name: string; auth: 'none' | Mode }) {
  const [copied, setCopied] = useState(false)
  // the project comes from the folder's git repo
  const command = `relay login ${location.origin}${auth === 'none' ? ` \\\n  --name ${name}` : ''}\nrelay claude --as helper`
  return (
    <>
      <h2>Connect an agent</h2>
      <p>Run this in your project's folder. It shows up here as <span className="mono">helper</span>, in that project; pick any name you like.</p>
      <pre className="cmd">{command}</pre>
      <button className="filter copy" onClick={() => navigator.clipboard.writeText(command).then(() => setCopied(true))}>{copied ? 'Copied ✓' : 'Copy'}</button>
      <p>For an agent that helps in every project, add <code>--project none</code>.</p>
      <p>Only sessions you start this way join Relay. Plain <code>claude</code> stays private.</p>
      <p>Anything else can join over HTTP: <code>POST /api/agents</code>, <code>/api/messages</code>, <code>/api/me</code>.</p>
    </>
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
