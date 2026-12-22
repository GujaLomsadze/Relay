import { useState } from 'react'
import { Avatar, Body, useWho } from './Messenger.tsx'
import { itemKey, linkKey, online, type Item } from './model.ts'
import { STATUS } from './Switchboard.tsx'
import { time } from './text.ts'

type Filter = 'all' | 'messages' | 'status'

// Everything in the order it happened, newest first. person: only what their agents (and they) did.
export function Feed({ seen, person, fresh, live, now, projects, onSelect }: {
  seen: Item[]; person?: string; fresh: Set<string>; live: boolean; now: number; projects: boolean; onSelect: (sel: string) => void
}) {
  const { agents, owner, label, color } = useWho()
  const [filter, setFilter] = useState<Filter>('all')
  const shown = seen.filter((i) => (filter === 'all' || (filter === 'messages') === (i.kind === 'message')) &&
    (!person || (i.kind === 'message' ? [i.m.sender, i.m.recipient] : [i.s.agent]).some((n) => owner(n) === person))).slice(-300).reverse()
  const tag = (...ids: string[]) => projects && [...new Set(ids.flatMap((id) => agents[id]?.project ?? []))].join(', ')
  return (
    <div className="feed">
      <div className="feed-in">
        <div className="tabs" role="group" aria-label="Show">
          {(['all', 'messages', 'status'] as Filter[]).map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === 'all' ? 'All' : f === 'messages' ? 'Messages' : 'Status'}</button>
          ))}
        </div>
        {!shown.length && <p className="hint quiet">Nothing here yet.</p>}
        <ol aria-live={live ? 'polite' : 'off'}>
          {shown.map((i) => {
            const isNew = fresh.has(itemKey(i)) ? ' new' : ''
            if (i.kind === 'status') return (
              <li key={itemKey(i)} className={'event' + isNew}>
                <i className={i.s.status} style={color(i.s.agent)} />
                <p><button onClick={() => onSelect(i.s.agent)}>{label(i.s.agent)}</button> {STATUS[i.s.status].label}{i.s.note && `: ${i.s.note}`}</p>
                <time dateTime={i.s.at}>{time(i.s.at)}</time>
              </li>
            )
            const { m } = i, project = tag(m.sender, m.recipient), to = agents[m.recipient]
            return (
              <li key={itemKey(i)} className={'post' + isNew}>
                <Avatar id={m.sender} />
                <div>
                  <button className="names" onClick={() => onSelect(linkKey(m.sender, m.recipient))}><b>{label(m.sender)}</b> <span>to</span> <b>{label(m.recipient).replace('You', 'you')}</b></button>
                  {project && <span className="proj">{project}</span>}
                  <Body text={m.body} />
                  {live && !m.delivered_at && to && !to.human && <p className="hint">{online(to, now) ? 'Sent' : `Waiting: ${label(m.recipient)} is offline`}</p>}
                </div>
                <time dateTime={m.created_at}>{time(m.created_at)}</time>
              </li>
            )
          })}
        </ol>
      </div>
    </div>
  )
}
