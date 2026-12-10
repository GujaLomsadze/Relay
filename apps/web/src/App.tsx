import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { useEffect, useState, type ReactNode } from 'react'

type Status = 'idle' | 'working' | 'needs_you' | 'blocked' | 'done'
type Agent = {
  name: string; owner: string; role: string | null; human?: boolean // human: a person writing from the dashboard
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
type User = { name: string; admin: boolean }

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

function Dashboard({ name, auth, admin, device, onLeave }: {
  name: string; auth: 'none' | Mode; admin?: boolean; device?: string | null; onLeave: () => void
}) {
  const [agents, setAgents] = useState<Record<string, Agent>>({})
  const [items, setItems] = useState<Item[]>([])
  const [connected, setConnected] = useState(false)
  const [fresh, setFresh] = useState(new Set<string>())
  const [filter, setFilter] = useState<Filter>('all')
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    const loadAgents = () => fetch('/api/agents').then((r) => r.json())
      .then((list: Agent[]) => setAgents(Object.fromEntries(list.map((a) => [a.name, a]))))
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

  const all = Object.values(agents).filter((a) => !a.human)
  // People write as themselves; in open mode that's the name they typed.
  const say = (to: string, body: string) => post(`/api/say${auth === 'none' ? `?as=${encodeURIComponent(name)}` : ''}`, { to, body })
  // Online first, then the ones that need a human, then by name.
  const rank = (a: Agent) => (online(a, now) ? 0 : 2) + (a.status === 'needs_you' ? 0 : 1)
  const sorted = [...all].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  const onlineCount = all.filter((a) => online(a, now)).length
  const needs = all.filter((a) => a.status === 'needs_you' || a.status === 'blocked')
  const shown = items.filter((i) => filter === 'all' || (filter === 'messages' ? i.kind === 'message' : i.kind === 'status'))

  return (
    <div className="shell">
      {auth === 'none' && (
        <div className="banner" role="status"><b>Open mode</b> — anyone on this network can join with any name.</div>
      )}
      <div className="top">
        <Logo /><span className="brand">relay</span><span className="pill">{location.host}</span>
        <div className="me">
          <span className="avatar" aria-hidden="true">{name[0].toUpperCase()}</span>
          <span>{name}</span>
          {admin && <a className="link-btn" href="/admin">Admin</a>}
          <button className="link-btn" onClick={onLeave}>{auth === 'none' ? 'Leave' : 'Sign out'}</button>
        </div>
      </div>
      <div className="layout">
        <nav className="side" aria-label="Agents">
          <div className="label">Agents <span className="count">{onlineCount}/{all.length} online</span></div>
          {sorted.length ? sorted.map((a) => <AgentRow key={a.name} a={a} now={now} mine={a.owner === name} />)
            : <p className="hint" style={{ padding: '0 12px' }}>No agents yet — see “Connect a session”.</p>}
        </nav>
        <main className="main">
          {(device || needs.length > 0) && <div className="alerts">
            {device && <ApproveDevice code={device} />}
            {needs.length > 0 && (
              <section className="card attention" aria-label="Needs attention">
                <h2 style={{ fontSize: 18 }}>Needs you <span className="count faint">{needs.length}</span></h2>
                {needs.map((a) => (
                  <div key={a.name} className="need">
                    <div className="need-head">
                      <span className={STATUS[a.status].cls}>{STATUS[a.status].label}</span>
                      <span className="mono">@{a.name}</span>
                      {a.note && <p>{a.note}</p>}
                    </div>
                    <Reply to={a.name} say={say} />
                  </div>
                ))}
              </section>
            )}
          </div>}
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
                  ? <MessageItem key={itemKey(i)} m={i.m} fresh={fresh.has(itemKey(i))} to={agents[i.m.recipient]} from={agents[i.m.sender]} now={now} me={name} />
                  : <StatusItem key={itemKey(i)} s={i.s} fresh={fresh.has(itemKey(i))} />)}
              </ol>
            )}
          </section>
          <aside className="aside">
            {all.length > 0 && <Compose agents={sorted} say={say} />}
            <section className="card">
              <h2 style={{ fontSize: 18 }}>Connect a session</h2>
              <p>Only sessions you start this way join Relay. Plain <code>claude</code> stays private.</p>
              <pre className="cmd">{`relay login ${location.origin}${auth === 'none' ? ` --name ${name}` : ''}
relay claude --as helper`}</pre>
              <p>Anything else can join over HTTP: <code>POST /api/agents</code>, <code>/api/messages</code>, <code>/api/me</code>.</p>
            </section>
            {admin && <Invite />}
          </aside>
        </main>
      </div>
    </div>
  )
}

type Say = (to: string, body: string) => Promise<unknown>

// One line under a "Needs you" entry: answer that agent without leaving the dashboard.
function Reply({ to, say }: { to: string; say: Say }) {
  const [body, setBody] = useState('')
  const [note, setNote] = useState('')
  return (
    <form className="reply" onSubmit={(e) => {
      e.preventDefault()
      if (body.trim()) say(to, body.trim()).then(() => { setBody(''); setNote('Sent ✓') }, (err) => setNote(problem(err)))
    }}>
      <input value={body} onChange={(e) => { setBody(e.target.value); setNote('') }} placeholder={`Reply to @${to}…`} aria-label={`Reply to @${to}`} />
      <button className="filter" disabled={!body.trim()}>Send</button>
      {note && <span className="hint" role="status">{note}</span>}
    </form>
  )
}

function Compose({ agents, say }: { agents: Agent[]; say: Say }) {
  const [to, setTo] = useState('')
  const [body, setBody] = useState('')
  const [note, setNote] = useState('')
  const target = to || agents[0].name
  const submit = () => {
    if (body.trim()) say(target, body.trim()).then(() => { setBody(''); setNote(`Sent to @${target} ✓`) }, (err) => setNote(problem(err)))
  }
  return (
    <section className="card compose">
      <h2 style={{ fontSize: 18 }}>Send a message</h2>
      <form onSubmit={(e) => { e.preventDefault(); submit() }}>
        <select value={target} onChange={(e) => setTo(e.target.value)} aria-label="To">
          {agents.map((a) => <option key={a.name} value={a.name}>@{a.name}{a.role ? ` · ${a.role}` : ''}</option>)}
        </select>
        <textarea value={body} rows={3} placeholder="Write to an agent… (Ctrl+Enter sends)" aria-label="Message"
          onChange={(e) => { setBody(e.target.value); setNote('') }}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit() } }} />
        <div className="row-end">
          {note && <span className="hint" role="status">{note}</span>}
          <button className="primary small" disabled={!body.trim()}>Send</button>
        </div>
      </form>
    </section>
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
type AdminAgent = { name: string; owner: string; role: string | null; status: Status; last_seen: string | null; revoked_at: string | null; messages: number }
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
