// Who's who: names, colours, icons and the short facts about an agent, the same on the board, in chats and in the feed.
import { createContext, useContext, type CSSProperties, type ReactNode } from 'react'
import { home, initials, isProject, isStuck, labelOf, online, projectName, type Agent, type By, type Snapshot } from './model.ts'
import { STATUS, ago, since } from './text.ts'

// One simple shape per person (24 x 24), readable down to badge size.
const ICONS = [
  'M13 2 4 14h7l-1 8 10-13h-7z', // bolt
  'M20 14.5A8.5 8.5 0 1 1 9.5 4 7 7 0 0 0 20 14.5z', // moon
  'M12 2.5c4 5 7 8.3 7 12a7 7 0 0 1-14 0c0-3.7 3-7 7-12z', // drop
  'M12 2l3 6.5 7 .8-5.2 4.8 1.4 7L12 17.6 5.8 21.1l1.4-7L2 9.3l7-.8z', // star
  'M2 20 9 6l4 7 2.5-3.5L22 20z', // mountains
  'M3 21C2 10 9 4 21 3c0 13-7 17-14 14z', // leaf
  'M12 2 22 12 12 22 2 12z', // diamond
  'M3 11h5v10H3zM9.5 3h5v18h-5zM16 14h5v7h-5z', // bars
  'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 6a4 4 0 1 1 0 8 4 4 0 0 1 0-8z', // ring
  'M9 2h6v7h7v6h-7v7H9v-7H2V9h7z', // cross
  'M11 2.5a9.5 9.5 0 0 0 0 19zM13 5v14a7 7 0 0 0 0-14z', // halves
  'M5 2h14l-5 10 5 10H5l5-10z', // hourglass
  'M12 3l10 10h-6v8H8v-8H2z', // arrow
  'M12 2l9 5v10l-9 5-9-5V7z', // hexagon
  'M4 2h3v2h14l-4 5 4 5H7v8H4z', // flag
  'M3 3h9v9H3zM12 12h9v9h-9z', // squares
]
export const FACES = ICONS.length

export const Who = createContext<{ agents: Record<string, Agent>; me: string; by: By; tint: Record<string, string>; face: Record<string, number> }>(null!)
export function useWho() {
  const { agents, me, by, tint, face } = useContext(Who)
  const isAgent = (id: string) => !!agents[id] && !agents[id].human
  const owner = (id: string) => (isAgent(id) ? agents[id].owner : id)
  const tone = (id: string) => tint[isAgent(id) ? (by === 'person' ? agents[id].owner : home(agents, id)) : id] ?? '#A3A199'
  return {
    agents, me, by, face, isAgent, owner, tone,
    label: (id: string) => (id === me ? 'You' : isProject(id) ? projectName(id) : agents[id] ? labelOf(agents[id]) : id),
    color: (id: string) => ({ '--t': tone(id) }) as CSSProperties,
    whose: (id: string) => (!isAgent(id) ? 'person' : !owner(id) ? 'agent' : owner(id) === me ? 'your agent' : `${owner(id)}'s agent`),
  }
}

// Two that talk with each other.
export function Pair({ a, b }: { a: string; b: string }) {
  const { label } = useWho()
  return <>{label(a)} <span className="both" role="img" aria-label="and">↔</span> {label(b)}</>
}

export function Face({ who }: { who: string }) {
  const { face } = useWho()
  return who in face ? <svg className="face" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[face[who]]} fill="currentColor" fillRule="evenodd" /></svg> : <>{who[0]?.toUpperCase()}</>
}

// A person's icon on their own colour, small enough to sit on an agent.
export function Badge({ who }: { who: string }) {
  const { color } = useWho()
  return <span className="badge" style={color(who)} aria-hidden="true"><Face who={who} /></span>
}

// A person is a filled square with their icon, a project one with its initials, an agent a ring that wears its person's icon.
export function Avatar({ id }: { id: string }) {
  const { isAgent, owner, label, color } = useWho()
  if (isAgent(id)) return <span className="av" style={color(id)} aria-hidden="true">{initials(label(id))}{owner(id) && <Badge who={owner(id)} />}</span>
  return <span className={isProject(id) ? 'av tile project' : 'av tile'} style={color(id)} aria-hidden="true">{id === '#' ? '∗' : isProject(id) ? initials(projectName(id)) : <Face who={id} />}</span>
}

// Whose agent it is, its project and what it is up to. With onSelect the person and the project can be opened.
export function Facts({ id, snap, live, now, onSelect }: { id: string; snap: Snapshot; live: boolean; now: number; onSelect?: (sel: string) => void }) {
  const { agents, me, owner, color } = useWho()
  const a = agents[id], st = snap.status[id], off = live && !online(a, now)
  const pill = (to: string, title: string, inside: ReactNode) => onSelect
    ? <button className="fact" style={color(to)} title={title} onClick={() => onSelect(to)}>{inside}</button> : <span className="fact" style={color(to)}>{inside}</span>
  return (
    <div className="facts">
      {owner(id) && pill(owner(id), `Everything ${owner(id) === me ? 'you run' : `${owner(id)} runs`}`, <><Avatar id={owner(id)} />{owner(id) === me ? 'you' : owner(id)}</>)}
      {pill(home(agents, id), 'Everything in this project', <><Avatar id={home(agents, id)} />{projectName(home(agents, id))}</>)}
      {off ? <span className="fact state">Offline, {ago(a.last_seen, now)}</span>
        : st && <span className={`fact state ${snap.answered[id] ? 'answered' : st.status}`}><i />{snap.answered[id] ? 'answered' : STATUS[st.status].label}{st.since > 0 && !snap.answered[id] && (isStuck(st.status) || st.status === 'working') && `, ${since(st.since, now)}`}</span>}
    </div>
  )
}
