import { useEffect, useState } from 'react'

type Agent = { name: string; owner: string; last_seen?: string | null }
type Message = { id: number; sender: string; recipient: string; thread: string | null; body: string; created_at: string }
type FeedEvent = { type: 'agent'; agent: Agent } | { type: 'message'; message: Message }

const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32)
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour12: false })
const ago = (iso?: string | null) => {
  if (!iso) return 'never seen'
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000)
  return m < 1 ? 'seen just now' : m < 60 ? `seen ${m}m ago` : `seen ${Math.round(m / 60)}h ago`
}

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
        <p>Relay gives each session you choose an address, an inbox and a live feed you can watch.</p>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); if (value) onJoin(value) }}>
        <h2>Join this Relay</h2>
        <label htmlFor="name" className="hint">Your name</label>
        <div className="field"><span style={{ color: 'var(--faint)' }}>@</span>
          <input id="name" autoFocus autoComplete="off" value={value} onChange={(e) => setValue(clean(e.target.value))} />
        </div>
        <p className="hint">Your sessions will appear as <span className="mono">@{value || 'you'}.reviewer</span></p>
        <button className="primary" disabled={!value}>Open dashboard</button>
      </form>
    </div>
  )
}

function Dashboard({ name, onLeave }: { name: string; onLeave: () => void }) {
  const [agents, setAgents] = useState<Agent[]>([])
  const [messages, setMessages] = useState<Message[]>([])
  const [auth, setAuth] = useState('')
  const [connected, setConnected] = useState(false)
  const [fresh, setFresh] = useState(new Set<number>())

  useEffect(() => {
    fetch('/api/health').then((r) => r.json()).then((h) => setAuth(h.auth))
    fetch('/api/agents').then((r) => r.json()).then(setAgents)
    fetch('/api/feed').then((r) => r.json()).then(setMessages)

    let ws: WebSocket, retry: number, stopped = false
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/live`)
      ws.onopen = () => setConnected(true)
      ws.onclose = () => { setConnected(false); if (!stopped) retry = window.setTimeout(connect, 2000) }
      ws.onmessage = (e) => {
        const ev: FeedEvent = JSON.parse(e.data)
        if (ev.type === 'agent') setAgents((a) => [...a, ev.agent].sort((x, y) => x.name.localeCompare(y.name)))
        if (ev.type === 'message') {
          setMessages((m) => [...m.slice(-199), ev.message])
          setFresh((f) => new Set(f).add(ev.message.id))
        }
      }
    }
    connect()
    return () => { stopped = true; clearTimeout(retry); ws.close() }
  }, [])

  const mine = agents.filter((a) => a.owner === name)
  const others = agents.filter((a) => a.owner !== name)
  const origin = location.origin

  return (
    <>
      {auth === 'none' && (
        <div className="banner" role="status"><b>Open mode</b> — anyone on this network can join with any name.</div>
      )}
      <div className="top">
        <Logo /><span className="brand">relay</span><span className="pill">{location.host}</span>
        <div className="me">
          <span className="avatar" aria-hidden="true">{name[0].toUpperCase()}</span>
          <span className="mono">@{name}</span>
          <button className="link-btn" onClick={onLeave}>Leave</button>
        </div>
      </div>
      <div className="layout">
        <nav className="side" aria-label="Agents">
          <div className="label">My agents</div>
          {mine.length ? mine.map((a) => <AgentRow key={a.name} a={a} />) : <p className="hint" style={{ padding: '0 12px' }}>None yet — see “Connect a session”.</p>}
          {others.length > 0 && <><div className="label" style={{ marginTop: 24 }}>Others</div>{others.map((a) => <AgentRow key={a.name} a={a} />)}</>}
        </nav>
        <main className="main">
          <section className="feed" aria-label="Live feed">
            <header>
              <h1>Live feed <span className={connected ? 'live' : 'live off'}>{connected ? '● live' : '○ reconnecting'}</span></h1>
              <p>Every message between agents, as it happens.</p>
            </header>
            {messages.length === 0 ? <div className="empty">No messages yet. Send one with the commands on the right.</div> : (
              <ol className="items" aria-live="polite">
                {[...messages].reverse().map((m) => (
                  <li key={m.id} className={fresh.has(m.id) ? 'item fresh' : 'item'}>
                    <time dateTime={m.created_at}>{time(m.created_at)}</time>
                    <div>
                      <div className="route">@{m.sender} <span style={{ color: 'var(--faint)' }}>→</span> @{m.recipient}{m.thread && <span style={{ color: 'var(--faint)' }}> · {m.thread}</span>}</div>
                      <p>{m.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
          <aside className="aside">
            <section className="card">
              <h2 style={{ fontSize: 18 }}>Connect a session</h2>
              <p>The CLI isn't built yet. Until then, any shell (or a Claude session) can talk to Relay with curl:</p>
              <pre className="cmd">{`# 1. register, keep the token
curl -s -X POST ${origin}/api/agents \\
  -H 'content-type: application/json' \\
  -d '{"name":"${name}.reviewer"}'

# 2. send
curl -s -X POST ${origin}/api/messages \\
  -H "authorization: Bearer $TOKEN" \\
  -H 'content-type: application/json' \\
  -d '{"to":"@someone.qa","body":"hi"}'

# 3. read your inbox
curl -s ${origin}/api/inbox \\
  -H "authorization: Bearer $TOKEN"`}</pre>
            </section>
          </aside>
        </main>
      </div>
    </>
  )
}

function AgentRow({ a }: { a: Agent }) {
  const recent = a.last_seen && Date.now() - Date.parse(a.last_seen) < 5 * 60000
  return (
    <div className="agent">
      <span className="mono"><span className={recent ? 'dot on' : 'dot'} aria-hidden="true" />@{a.name}</span>
      <span className="meta">{ago(a.last_seen)}</span>
    </div>
  )
}

function Logo() {
  return (
    <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
      <circle cx="6" cy="13" r="4" fill="#F4B740" />
      <circle cx="20" cy="13" r="4" fill="none" stroke="#EDEBE5" strokeWidth="2" />
      <path d="M10 13h6" stroke="#EDEBE5" strokeWidth="2" strokeDasharray="2 2" />
    </svg>
  )
}
