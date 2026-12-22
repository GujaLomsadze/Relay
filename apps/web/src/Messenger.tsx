import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { isStuck, labelOf, linkEnds, linkKey, online, type Agent, type Message, type Snapshot, type Status } from './model.ts'
import { STATUS } from './Switchboard.tsx'
import { ago, problem, since, time } from './text.ts'

export type Say = (to: string, body: string) => Promise<unknown>
export type Stuck = { name: string; mine: boolean; status: Status; note: string | null; since: number }

// Everyone on this Relay, so any piece of the dashboard can show a name, whose it is and their colour.
export const Who = createContext<{ agents: Record<string, Agent>; me: string; tint: Record<string, string> }>(null!)
export function useWho() {
  const { agents, me, tint } = useContext(Who)
  const owner = (id: string) => (agents[id] && !agents[id].human ? agents[id].owner : id)
  return {
    agents, me, owner,
    label: (id: string) => (id === me ? 'You' : agents[id] ? labelOf(agents[id]) : id),
    color: (id: string) => ({ '--t': tint[owner(id)] ?? '#A3A199' }) as CSSProperties,
    whose: (id: string) => (!agents[id] || agents[id].human ? 'person' : !owner(id) ? 'agent' : owner(id) === me ? 'your agent' : `${owner(id)}'s agent`),
  }
}

// A person is a filled square, an agent a ring in its person's colour.
export function Avatar({ id }: { id: string }) {
  const { agents, me, label, color } = useWho()
  return <span className={!agents[id] || agents[id].human ? 'av person' : 'av'} style={color(id)} aria-hidden="true">{(id === me ? me : label(id))[0].toUpperCase()}</span>
}

type Props = {
  sel: string | null; needs: Stuck[]; snap: Snapshot; live: boolean; now: number
  read: Record<string, number>; onSelect: (sel: string | null) => void; say: Say
}
// Beside the board: your conversations and everyone else's, or one of them.
export function Messenger(p: Props) {
  const { agents, me } = useWho()
  const ends = linkEnds(p.sel) ?? (p.sel && agents[p.sel] && !agents[p.sel].human ? [me, p.sel] as [string, string] : null)
  return ends ? <Chat {...p} ends={ends} /> : <Inbox {...p} person={p.sel?.replace(/^~/, '') ?? null} />
}

function Inbox({ person, needs, snap, now, read, onSelect }: Props & { person: string | null }) {
  const { agents, me, owner, label } = useWho()
  const last = useMemo(() => {
    const m = new Map<string, Message>()
    for (const i of snap.seen) if (i.kind === 'message') m.set(linkKey(i.m.sender, i.m.recipient), i.m)
    return m
  }, [snap.seen])
  const inScope = (id: string) => !person || owner(id) === person
  const talks = snap.links.filter((l) => inScope(l.a) || inScope(l.b)).sort((a, b) => b.last - a.last)
  const waiting = needs.filter((n) => inScope(n.name))
  const runs = Object.values(agents).filter((a) => !a.human && a.owner === person).map(labelOf)
  const ask = (n: Stuck) => (
    <button key={n.name} className="convo ask" onClick={() => onSelect(n.name)}>
      <Avatar id={n.name} />
      <span><span className="line"><b>{label(n.name)}</b><time>{since(n.since, now)}</time></span>
        <span className="said">{n.note || (n.status === 'blocked' ? 'is blocked' : 'needs an answer')}</span></span>
    </button>
  )
  const mine = waiting.filter((n) => n.mine), others = waiting.filter((n) => !n.mine)
  return (
    <>
      <div className="side-head">
        {person ? <div className="id"><Avatar id={person} /><div><h2>{person}{person === me && ' (you)'}</h2><p>{runs.length ? `Runs ${runs.join(', ')}` : 'Runs no agents yet'}</p></div></div> : <h2>Conversations</h2>}
        {person && person !== me && agents[person]?.human && <button className="filter" onClick={() => onSelect(linkKey(me, person))}>Message {person}</button>}
      </div>
      <div className="side-list">
        {mine.length > 0 && <><h3>Waiting for you</h3>{mine.map(ask)}</>}
        {others.length > 0 && <div className="others"><h3>Waiting for someone else</h3>{others.map(ask)}</div>}
        {waiting.length > 0 && talks.length > 0 && <h3>Everything else</h3>}
        {talks.map((l) => {
          const m = last.get(l.key)!, dm = l.a === me || l.b === me, other = l.a === me ? l.b : l.a
          const fresh = '' in read && m.sender !== me && m.id > (read[l.key] ?? read[''])
          return (
            <button key={l.key} className={fresh ? 'convo new' : 'convo'} onClick={() => onSelect(l.key)}>
              {dm ? <span className="solo"><Avatar id={other} /></span> : <span className="duo"><Avatar id={l.a} /><Avatar id={l.b} /></span>}
              <span><span className="line"><b>{dm ? label(other) : `${label(l.a)}, ${label(l.b)}`}</b><time>{since(l.last, now)}</time></span>
                <span className="said cut">{label(m.sender)}: {m.body.replace(/`|\*\*/g, '')}</span></span>
              {fresh && <span className="sr">new</span>}
            </button>
          )
        })}
        {!talks.length && !waiting.length && <p className="hint pad">Nothing yet. Conversations show up here as agents talk.</p>}
      </div>
    </>
  )
}

const PAUSE = 10 * 60_000 // a gap this long starts a new block with its own time

function Chat({ sel, ends, needs, snap, live, now, onSelect, say }: Props & { ends: [string, string] }) {
  const { agents, me, owner, label, whose } = useWho()
  const key = linkKey(...ends), dm = ends.includes(me), other = ends[0] === me ? ends[1] : ends[0], agent = agents[other]
  const talk = useMemo(() => snap.seen.flatMap((i) => (i.kind === 'message' && linkKey(i.m.sender, i.m.recipient) === key ? [i.m] : [])), [snap.seen, key])
  const also = dm && !agent?.human ? snap.links.filter((l) => l.key !== key && (l.a === other || l.b === other)).sort((a, b) => b.last - a.last) : []
  const busy = ends.filter((n) => snap.status[n]?.status === 'working' && (!live || online(agents[n], now)))
  const st = dm && !agent?.human ? snap.status[other] : undefined, answer = snap.answered[other]
  const stuck = st && isStuck(st.status) ? st : undefined
  const mine = needs.filter((n) => n.mine && n.name !== other)
  const mail = talk.at(-1)

  // Stay with the newest message, unless you scrolled up to read.
  const list = useRef<HTMLDivElement>(null), low = useRef(true)
  useLayoutEffect(() => { if (low.current) list.current!.scrollTop = list.current!.scrollHeight }, [talk.length, busy.length, stuck, answer])

  return (
    <>
      <div className="side-head">
        <button className="back" onClick={() => onSelect(null)}>← Conversations</button>
        {dm ? <div className="id"><Avatar id={other} /><div><h2>{label(other)}</h2>
          <p>{[agent?.human ? '' : agent?.role, whose(other), agent?.project].filter(Boolean).join(', ')}{live && agent && !agent.human && !online(agent, now) && `. Offline, ${ago(agent.last_seen, now)}`}</p></div></div>
          : <div className="id"><span className="duo"><Avatar id={ends[0]} /><Avatar id={ends[1]} /></span><div><h2>{label(ends[0])} and {label(ends[1])}</h2>
            <p>{whose(ends[0]) === whose(ends[1]) && owner(ends[0]) ? `Both ${whose(ends[0])}s` : ends.map(whose).join(' and ')}</p></div></div>}
        {st && !stuck && (st.note || st.status !== 'idle') && st.status !== 'working' && <p className="state">{STATUS[st.status].label}{st.note && `: ${st.note}`}</p>}
        {also.length > 0 && <p className="also">Also talking to {also.slice(0, 6).map((l) => <button key={l.key} onClick={() => onSelect(l.key)}>{label(l.a === other ? l.b : l.a)}</button>)}{also.length > 6 && `and ${also.length - 6} more`}</p>}
      </div>
      <div className="side-list chat" ref={list} onScroll={(e) => { const b = e.currentTarget; low.current = b.scrollHeight - b.scrollTop - b.clientHeight < 60 }}>
        {!talk.length && <p className="hint quiet">{live ? `No recent messages ${dm ? `with ${label(other)}` : 'between them'}.` : 'Nothing sent yet at this moment.'}</p>}
        {talk.map((m, i) => {
          const before = talk[i - 1], after = talk[i + 1], at = Date.parse(m.created_at)
          const pause = !before || at - Date.parse(before.created_at) > PAUSE, own = m.sender === me
          const first = pause || before.sender !== m.sender, end = !after || after.sender !== m.sender || Date.parse(after.created_at) - at > PAUSE
          return (
            <div key={m.id}>
              {pause && <p className="pause">{time(m.created_at)}</p>}
              <div className={['msg', own && 'own', first && 'first', end && 'end'].filter(Boolean).join(' ')} title={time(m.created_at)}>
                {!own && (end ? <Avatar id={m.sender} /> : <i />)}
                <div>{first && !dm && <span className="by">{label(m.sender)}</span>}<div className="bubble"><Body text={m.body} /></div></div>
              </div>
            </div>
          )
        })}
        {mail && !agents[mail.recipient]?.human && (dm ? mail.sender === me : !mail.delivered_at) &&
          <p className={dm ? 'receipt' : 'receipt left'}>{mail.delivered_at ? 'Read' : live && !online(agents[mail.recipient], now) ? `Waiting: ${label(mail.recipient)} is offline` : 'Sent'}</p>}
        {busy.map((n) => <p key={n} className="busy"><i />{label(n)} is working{snap.status[n].note && `: ${snap.status[n].note}`}</p>)}
      </div>
      <div className="foot">
        {stuck && (answer
          ? <div className="asked"><p>{label(answer.sender)} answered: {stuck.note}</p>
            {mine.length > 0 && <button className="filter" onClick={() => onSelect(mine[0].name)}>Next: {label(mine[0].name)} →</button>}</div>
          : <Question stuck={stuck} from={label(other)} waitsFor={!owner(other) || owner(other) === me ? 'you' : owner(other)} choices={live ? agent?.choices ?? [] : []} say={(x) => say(other, x)} />)}
        {dm ? <Compose key={other} label={stuck && !answer ? 'Write your own answer' : `Message ${label(other)}`} say={(x) => { low.current = true; return say(other, x) }} />
          : <div className="join-in"><p>You're reading along.</p>{ends.filter((n) => agents[n]).map((n) => <button key={n} className="filter" onClick={() => onSelect(agents[n].human ? linkKey(me, n) : n)}>Message {label(n)}</button>)}</div>}
      </div>
    </>
  )
}

// What a stuck agent asks, with its suggested answers one click away.
function Question({ stuck, from, waitsFor, choices, say }: { stuck: { status: Status; note: string | null }; from: string; waitsFor: string; choices: string[]; say: (body: string) => Promise<unknown> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pick = (x: string) => { setBusy(true); say(x).then(() => setError(''), (e) => setError(problem(e))).finally(() => setBusy(false)) }
  return (
    <section className="question" aria-label={`What ${from} needs`}>
      <p>{stuck.status === 'blocked' ? `${from} is blocked` : `${from} is waiting for ${waitsFor}`}</p>
      <h3>{stuck.note || "It didn't say what it needs. Ask it."}</h3>
      {choices.length > 0 && <div className="choices">{choices.map((x) => <button key={x} disabled={busy} onClick={() => pick(x)}>{x}</button>)}</div>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  )
}

function Compose({ label, say }: { label: string; say: (body: string) => Promise<unknown> }) {
  const [body, setBody] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = () => {
    if (!body.trim() || busy) return
    setBusy(true)
    say(body.trim()).then(() => { setBody(''); setError('') }, (e) => setError(problem(e))).finally(() => setBusy(false))
  }
  return (
    <>
      {error && <p className="error" role="alert">{error}</p>}
      <form className="compose" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <textarea value={body} rows={1} autoFocus={innerWidth > 900} placeholder={label} aria-label={label} title="Enter sends, Shift+Enter starts a new line"
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} />
        <button aria-label="Send" disabled={!body.trim() || busy}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" /></svg></button>
      </form>
    </>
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
export function Body({ text }: { text: string }) {
  const long = text.length > 360 || text.split('\n').length > 5
  const [open, setOpen] = useState(false)
  return (
    <>
      <p className={long && !open ? 'body clamp' : 'body'}><Rich text={text} /></p>
      {long && <button className="more" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show more'}</button>}
    </>
  )
}
