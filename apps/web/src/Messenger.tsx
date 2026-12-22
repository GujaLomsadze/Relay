import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flows, home, isProject, isStuck, labelOf, linkEnds, linkKey, online, type Link, type Message, type Snapshot, type Status } from './model.ts'
import { STATUS, problem, since, time } from './text.ts'
import { Avatar, Badge, Facts, useWho } from './Who.tsx'

export type Say = (to: string, body: string) => Promise<unknown>
export type Stuck = { name: string; mine: boolean; status: Status; note: string | null; since: number }

type Props = {
  sel: string | null; needs: Stuck[]; snap: Snapshot; live: boolean; now: number
  read: Record<string, number>; onSelect: (sel: string | null) => void; say: Say
}
// Beside the board: your conversations and everyone else's, or one of them. In a wide drawer the list stays next to the chat.
export function Messenger(p: Props) {
  const { me, isAgent } = useWho()
  const ends = linkEnds(p.sel) ?? (p.sel && isAgent(p.sel) ? [me, p.sel] as [string, string] : null)
  if (!ends || ends.some(isProject)) return <Inbox key={p.sel} {...p} />
  return <div className="two"><div className="pane list"><Inbox {...p} sel={null} open={linkKey(...ends)} /></div><div className="pane"><Chat key={p.sel} {...p} ends={ends} /></div></div>
}

// sel narrows the list to a person, a project, or what goes on between two projects. open: the conversation shown beside it.
function Inbox({ sel, open, needs, snap, live, now, read, onSelect }: Props & { open?: string }) {
  const { agents, me, by, owner, label, isAgent, color } = useWho()
  const last = useMemo(() => {
    const m = new Map<string, Message>()
    for (const i of snap.seen) if (i.kind === 'message') m.set(linkKey(i.m.sender, i.m.recipient), i.m)
    return m
  }, [snap.seen])
  const at = (id: string) => home(agents, id), between = linkEnds(sel), project = !between && sel && isProject(sel) ? sel : null, person = !between && !project && sel ? sel.replace(/^~/, '') : null
  const inScope = (id: string) => (person ? owner(id) === person : !project || at(id) === project)
  const talks = snap.links.filter((l) => (between ? linkKey(at(l.a), at(l.b)) === sel : inScope(l.a) || inScope(l.b))).sort((a, b) => b.last - a.last)
  const waiting = between ? [] : needs.filter((n) => inScope(n.name))
  const bots = Object.values(agents).filter((a) => !a.human), inside = bots.filter((a) => inScope(a.name))
  const working = (list: typeof bots) => list.filter((a) => snap.status[a.name]?.status === 'working' && (!live || online(a, now)))
  const ask = (n: Stuck) => (
    <button key={n.name} className="convo ask" onClick={() => onSelect(n.name)}>
      <Avatar id={n.name} />
      <span><span className="line"><b>{label(n.name)}</b><time>{since(n.since, now)}</time></span>
        <span className="said">{n.note || (n.status === 'blocked' ? 'is blocked' : 'needs an answer')}</span></span>
    </button>
  )
  const row = (l: Link) => {
    const m = last.get(l.key)!, dm = l.a === me || l.b === me, other = l.a === me ? l.b : l.a
    const fresh = '' in read && m.sender !== me && m.id > (read[l.key] ?? read[''])
    return (
      <button key={l.key} className={['convo', fresh && 'new', l.key === open && 'on'].filter(Boolean).join(' ')} onClick={() => onSelect(l.key)}>
        {dm ? <span className="solo"><Avatar id={other} /></span> : <span className="duo"><Avatar id={l.a} /><Avatar id={l.b} /></span>}
        <span><span className="line"><b>{dm ? label(other) : `${label(l.a)}, ${label(l.b)}`}</b><time>{since(l.last, now)}</time></span>
          <span className="said cut">{label(m.sender)}: {m.body.replace(/`|\*\*/g, '')}</span></span>
        {fresh && <span className="sr">new</span>}
      </button>
    )
  }
  const section = (title: string, rows: ReactNode[]) => rows.length > 0 && <div key={title}><h3>{title}</h3>{rows}</div>
  const mine = waiting.filter((n) => n.mine), others = waiting.filter((n) => !n.mine)
  const homes = [...new Set(bots.map((a) => at(a.name)))].sort((a, b) => Number(a === '#') - Number(b === '#') || a.localeCompare(b))
  // A chat with a person belongs to the agent's project.
  const place = (l: Link) => { const [p, q] = [at(l.a), at(l.b)]; return !isProject(p) ? (isProject(q) ? q : '') : !isProject(q) || p === q ? p : '' }
  const facts = project && inside.length > 0 && `${inside.length} ${inside.length === 1 ? 'agent' : 'agents'}, ${working(inside).length} working`
  return (
    <>
      <div className="side-head">
        {sel && <button className="back" onClick={() => onSelect(null)}>← Everything</button>}
        {between ? <div className="id"><span className="duo"><Avatar id={between[0]} /><Avatar id={between[1]} /></span><div><h2>{label(between[0])} and {label(between[1]).replace(/^You$/, 'you')}</h2><p>What they said to each other</p></div></div>
          : project ? <div className="id"><Avatar id={project} /><div><h2>{label(project)}</h2><p>{facts || 'No agents here'}</p></div></div>
          : person ? <div className="id"><Avatar id={person} /><div><h2>{person}{person === me && ' (you)'}</h2><p>{inside.length ? `Runs ${inside.length} ${inside.length === 1 ? 'agent' : 'agents'}` : 'Runs no agents yet'}</p></div></div> : <h2>{by === 'overview' ? 'Right now' : 'Conversations'}</h2>}
        {(project || person) && inside.length > 0 && <div className="also">{inside.map((a) => (
          <button key={a.name} style={color(a.name)} className={snap.status[a.name]?.status} title={snap.status[a.name]?.note ?? undefined} onClick={() => onSelect(a.name)}>{project && a.owner ? <Badge who={a.owner} /> : <i />}{labelOf(a)}</button>))}</div>}
        {person && person !== me && agents[person]?.human && <button className="filter" onClick={() => onSelect(linkKey(me, person))}>Message {person}</button>}
      </div>
      <div className="side-list">
        {section('Waiting for you', mine.map(ask))}
        {others.length > 0 && <div className="others">{section('Waiting for someone else', others.map(ask))}</div>}
        {by === 'overview' && !sel ? <>
          {section('Projects', homes.map((h) => {
            const list = bots.filter((a) => at(a.name) === h), busy = working(list)
            return <button key={h} className="convo" onClick={() => onSelect(h)}><Avatar id={h} /><span><span className="line"><b>{label(h)}</b><time>{busy.length} of {list.length} working</time></span>
              <span className="said cut">{busy.flatMap((a) => snap.status[a.name].note ?? []).join(', ') || 'quiet'}</span></span></button>
          }))}
          {section('Who talks to whom', flows(snap.links, agents).filter((l) => isProject(l.a) || isProject(l.b)).sort((a, b) => b.n - a.n).map((l) => (
            <button key={l.key} className="convo" onClick={() => onSelect(l.key)}><span className="duo"><Avatar id={l.a} /><Avatar id={l.b} /></span><span><span className="line"><b>{label(l.a)}, {label(l.b)}</b><time>{since(l.last, now)}</time></span>
              <span className="said">{l.n} {l.n === 1 ? 'message' : 'messages'}</span></span></button>)))}
        </> : by === 'project' && !sel ? [...homes.map((h) => section(label(h), talks.filter((l) => place(l) === h).map(row))),
          section('Between projects', talks.filter((l) => !place(l) && (isAgent(l.a) || isAgent(l.b))).map(row)), section('People', talks.filter((l) => !isAgent(l.a) && !isAgent(l.b)).map(row))]
          : waiting.length > 0 ? section('Everything else', talks.map(row)) : talks.map(row)}
        {!talks.length && !waiting.length && !(by === 'overview' && !sel) && <p className="hint pad">Nothing yet. Conversations show up here as agents talk.</p>}
      </div>
    </>
  )
}

const PAUSE = 10 * 60_000 // a gap this long starts a new block with its own time

function Chat({ sel, ends, needs, snap, live, now, onSelect, say }: Props & { ends: [string, string] }) {
  const { agents, me, owner, label, whose, isAgent, color } = useWho()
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
        {dm ? <>
          <div className="id"><Avatar id={other} /><div><h2>{label(other)}</h2><p>{!isAgent(other) ? 'person' : agent.role || whose(other)}</p></div></div>
          {isAgent(other) && <Facts id={other} snap={snap} live={live} now={now} onSelect={onSelect} />}
        </> : <>
          <div className="id"><span className="duo"><Avatar id={ends[0]} /><Avatar id={ends[1]} /></span><div><h2>{label(ends[0])} and {label(ends[1])}</h2></div></div>
          {ends.map((n) => <div key={n} className="party"><button onClick={() => onSelect(n)}>{label(n)}</button>{agents[n]?.role && !agents[n].human && <span>{agents[n].role}</span>}{isAgent(n) && <Facts id={n} snap={snap} live={live} now={now} onSelect={onSelect} />}</div>)}
        </>}
        {st && !stuck && st.note && st.status !== 'working' && <p className="state">{STATUS[st.status].label}: {st.note}</p>}
        {also.length > 0 && <div className="also"><span>Also talking to</span>{also.slice(0, 6).map((l) => { const n = l.a === other ? l.b : l.a
          return <button key={l.key} style={color(n)} className={snap.status[n]?.status} title={`${l.n} ${l.n === 1 ? 'message' : 'messages'}, last ${since(l.last, now)}`} onClick={() => onSelect(l.key)}>{owner(n) ? <Badge who={owner(n)} /> : <i />}{label(n)}</button> })}{also.length > 6 && <span>and {also.length - 6} more</span>}</div>}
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
              <div style={color(m.sender)} className={['msg', own && 'own', first && 'first', end && 'end'].filter(Boolean).join(' ')} title={time(m.created_at)}>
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
