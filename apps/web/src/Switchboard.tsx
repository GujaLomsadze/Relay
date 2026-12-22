import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { along, curve, layout, route, type Curve, type Place, type Point } from './layout.ts'
import { isStuck, itemAt, linkEnds, linkKey, online, type Item, type Node, type Snapshot, type Status } from './model.ts'

export type Pulse = { from: string; to: string; at: number; ms: number; landed?: boolean } // one message on its way; ms is how long it takes

export const STATUS: Record<Status, { label: string; cls: string }> = {
  idle: { label: 'idle', cls: 'chip' },
  working: { label: 'working', cls: 'chip working' },
  needs_you: { label: 'needs you', cls: 'chip needs' },
  blocked: { label: 'blocked', cls: 'chip blocked' },
  done: { label: 'done', cls: 'chip done' },
}
const calm = matchMedia('(prefers-reduced-motion: reduce)')

// The camera: a board point p is drawn at p * k + (x, y).
type Camera = { x: number; y: number; k: number }
const MIN_ZOOM = 0.25, MAX_ZOOM = 2.5
const COOL = 420, FADE = 1800 // how fast a wire cools after a message (ms), and when it is surely dark again
const clampZoom = (k: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k))
const zoomAt = (c: Camera, x: number, y: number, by: number): Camera => {
  const k = clampZoom(c.k * by), f = k / c.k
  return { k, x: x - (x - c.x) * f, y: y - (y - c.y) * f }
}
const fit = ({ w, h }: Place, W: number, H: number): Camera => {
  const free = H - 50 // the zoom buttons sit below the picture
  const k = Math.max(W < 600 ? 0.62 : MIN_ZOOM, Math.min(W / w, free / h, 1.25)) // names stay readable on a phone; drag to see the rest
  return { k, x: (W - w * k) / 2, y: Math.max(0, (free - h * k) / 2) }
}

type Scene = {
  tint: Record<string, string>
  nodes: Node[]; snap: Snapshot; place: Place; wires: Map<string, number>; sel: string | null; hover: string | null; now: number; W: number; H: number
}
// The wire as seen from one end; both directions share one shape.
const wire = (v: Scene, pos: Record<string, Point>, from: string, to: string): Curve | null => {
  const bend = v.wires.get(linkKey(from, to))
  if (bend === undefined || !pos[from] || !pos[to]) return null
  return from < to ? curve(pos[from], pos[to], bend) : curve(pos[from], pos[to], -bend)
}

function paint(ctx: CanvasRenderingContext2D, v: Scene, pos: Record<string, Point>, cam: Camera, pulses: Pulse[], ts: number) {
  const d = Math.min(devicePixelRatio || 1, 2)
  ctx.setTransform(d, 0, 0, d, 0, 0)
  ctx.clearRect(0, 0, v.W, v.H)
  ctx.setTransform(d * cam.k, 0, 0, d * cam.k, d * cam.x, d * cam.y)
  ctx.lineCap = ctx.lineJoin = 'round'
  // Everyone's agents circle them, in their colour.
  const picked = linkEnds(v.sel) ?? (v.sel ? [v.sel] : null), warm = picked && new Set(v.nodes.filter((n) => picked.includes(n.id)).map((n) => n.group))
  for (const hub of v.nodes) {
    const r = v.place.rings[hub.id], p = pos[hub.id]
    if (!r) continue
    const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r), color = v.tint[hub.group] ?? '#A3A199'
    glow.addColorStop(0, color + '12'); glow.addColorStop(1, color + '00')
    ctx.globalAlpha = !warm || warm.has(hub.group) ? 1 : 0.3
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 2 * Math.PI)
    ctx.fillStyle = glow; ctx.fill()
    ctx.strokeStyle = color + '50'; ctx.lineWidth = 1; ctx.stroke()
  }
  const person = v.nodes.find((n) => n.person && n.id === v.sel)?.group, theirs = new Set(v.nodes.filter((n) => person !== undefined && n.group === person).map((n) => n.id))
  // Wires are hairlines, a touch lighter for some minutes after a message. Selecting or pointing at something warms its own.
  const on = (l: Snapshot['links'][number], f: string | null) => !!f && (l.key === f || l.a === f || l.b === f)
  for (const l of v.snap.links) {
    const c = wire(v, pos, l.a, l.b)
    if (!c) continue
    const lit = on(l, v.sel) || on(l, v.hover), recent = Math.min(1, Math.exp(-(v.now - l.last) / 180_000)) * 34
    ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7])
    ctx.strokeStyle = lit ? 'rgb(196,122,84)' : `rgb(${50 + recent},${51 + recent},${55 + recent})`
    ctx.lineWidth = (lit ? 1.4 : 1) + Math.min(l.n, 12) * 0.04
    ctx.globalAlpha = v.sel && !lit && !theirs.has(l.a) && !theirs.has(l.b) ? 0.35 : 1; ctx.stroke()
  }
  ctx.globalAlpha = 1
  // A message warms the wire as it passes, and the wire cools behind it like a lamp filament.
  ctx.lineCap = 'butt'
  for (const p of pulses) {
    const c = wire(v, pos, p.from, p.to), link = v.snap.links.find((l) => l.key === linkKey(p.from, p.to))
    if (!c || !link) continue
    for (let i = 0, S = 64; i < S; i++) {
      const age = ts - p.at - ((i + 0.5) / S) * p.ms // since the message passed this bit of wire
      const heat = age < 0 ? Math.max(0, 1 + age / 110) ** 2 : Math.exp(-age / COOL)
      if (heat < 0.02) continue
      const a = along(c, i / S), b = along(c, (i + 1) / S), white = Math.max(0, heat - 0.75) * 4
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y)
      ctx.globalAlpha = v.sel && !on(link, v.sel) && !warm?.has(v.nodes.find((n) => n.id === p.from)?.group ?? '') ? 0.2 : 1
      ctx.strokeStyle = `rgba(226,103,43,${heat * 0.1})`; ctx.lineWidth = 9; ctx.stroke()
      ctx.strokeStyle = `rgba(255,${176 + white * 70},${128 + white * 110},${heat})`; ctx.lineWidth = 1 + heat * 0.8; ctx.stroke()
    }
  }
  ctx.globalAlpha = 1
  // The wire you point at says whose it is, at the same size however far you zoomed.
  const link = v.snap.links.find((l) => l.key === (v.hover ?? v.sel)), c = link && wire(v, pos, link.a, link.b)
  if (link && c) {
    const m = along(c, 0.5), name = (id: string) => v.nodes.find((n) => n.id === id)?.label, text = `${name(link.a)} and ${name(link.b)}: ${link.n} ${link.n === 1 ? 'message' : 'messages'}`
    ctx.setTransform(d, 0, 0, d, 0, 0)
    ctx.font = '13px "Schibsted Grotesk", sans-serif'
    const w = ctx.measureText(text).width + 20, x = Math.max(w / 2 + 4, Math.min(v.W - w / 2 - 4, m.x * cam.k + cam.x)), y = m.y * cam.k + cam.y
    ctx.fillStyle = '#222327'; ctx.beginPath(); ctx.roundRect(x - w / 2, y - 14, w, 28, 14); ctx.fill()
    ctx.fillStyle = '#EDEBE5'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y + 1)
  }
}

// ready: history has loaded, so the wires are known. look: an agent to bring into view (picked outside the board).
export function Switchboard({ nodes, snap, live, ready, now, me, tint, projects, sel, look, onSelect, pulses }: {
  nodes: Node[]; snap: Snapshot; live: boolean; ready: boolean; now: number; me: string
  tint: Record<string, string>; projects: boolean // projects: say which one each agent is in
  sel: string | null; look: string | null; onSelect: (sel: string | null) => void; pulses: RefObject<Pulse[]>
}) {
  const stage = useRef<HTMLDivElement>(null), world = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null)
  const els = useRef(new Map<string, HTMLButtonElement>())
  const shown = useRef<Record<string, Point>>({}) // where nodes are drawn now; they glide to a new place when the layout changes
  const cam = useRef<Camera>({ x: 0, y: 0, k: 1 }), goal = useRef<Camera | null>(null) // where the camera is, and where it is gliding to
  const placed = useRef(false) // the first picture appears in place; only later changes glide
  const [moved, setMoved] = useState(false) // you took over the camera, so it stops fitting itself
  const [size, setSize] = useState({ W: 0, H: 0 })
  const [hover, setHover] = useState<string | null>(null)
  const [tidied, setTidied] = useState(0)

  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize({ W: e.contentRect.width, H: e.contentRect.height }))
    ro.observe(stage.current!)
    return () => ro.disconnect()
  }, [])
  // Agents are only re-seated when one joins or leaves, or on Tidy up: never because a message was sent.
  const ids = nodes.map((n) => `${n.id} ${n.group}`).join('\n')
  const ratio = size.W / (size.H || 1), aspect = ratio > 1.25 ? 1.6 : ratio > 0.85 ? 1.05 : 0.65
  const place = useMemo(() => layout(nodes, snap.links, aspect), [ids, aspect, ready, tidied])
  const wireKeys = snap.links.map((l) => l.key).join('\n')
  const wires = useMemo(() => new Map(snap.links.filter((l) => l.a !== l.b && place.pos[l.a] && place.pos[l.b])
    .map((l) => [l.key, route(l.a, l.b, place.pos, place.rings)])), [place, wireKeys])

  const latest = useRef<Scene>(null!)
  const dirty = useRef(true)
  latest.current = { tint, nodes, snap, place, wires, sel, hover, now, W: size.W, H: size.H }
  useEffect(() => { dirty.current = true })

  const glide = (to: Camera) => { if (calm.matches || !placed.current) { cam.current = to; goal.current = null } else goal.current = to; dirty.current = true }
  const fitAll = () => { setMoved(false); glide(fit(place, size.W, size.H)) }
  const zoom = (by: number) => { setMoved(true); glide(zoomAt(goal.current ?? cam.current, size.W / 2, size.H / 2, by)) }

  // Bring a picked agent to the middle, close enough to read; otherwise keep everything in view until you move the camera.
  useEffect(() => {
    if (!size.W || !size.H) return
    const p = look && place.pos[look]
    if (p) {
      const k = Math.min(1.25, Math.max(1, cam.current.k))
      glide({ k, x: size.W / 2 - p.x * k, y: size.H / 2 - p.y * k })
    } else if (!moved) glide(fit(place, size.W, size.H))
  }, [place, size, look])

  useEffect(() => {
    const c = canvas.current!, d = Math.min(devicePixelRatio || 1, 2)
    c.width = size.W * d; c.height = size.H * d
    dirty.current = true
  }, [size])

  useEffect(() => {
    let raf: number
    const flash = (id: string) => els.current.get(id)?.firstElementChild
      ?.animate([{ boxShadow: '0 0 0 5px rgba(255,190,150,0.22)' }, { boxShadow: '0 0 0 5px rgba(255,190,150,0)' }], { duration: 1400, easing: 'ease-out' })
    const frame = (ts: number) => {
      raf = requestAnimationFrame(frame)
      const v = latest.current
      if (!v.W) return
      if (calm.matches) pulses.current = []
      for (const p of pulses.current) if (!p.landed && ts - p.at >= p.ms) { p.landed = true; flash(p.to) }
      if (pulses.current.some((p) => ts - p.at >= p.ms + FADE)) {
        pulses.current = pulses.current.filter((p) => ts - p.at < p.ms + FADE)
        dirty.current = true
      }
      if (!dirty.current && !pulses.current.length) return
      dirty.current = false
      const c = cam.current, g = goal.current
      if (g) {
        const close = Math.abs(g.x - c.x) + Math.abs(g.y - c.y) < 0.5 && Math.abs(g.k - c.k) < 0.001
        cam.current = close ? g : { x: c.x + (g.x - c.x) * 0.16, y: c.y + (g.y - c.y) * 0.16, k: c.k + (g.k - c.k) * 0.16 }
        if (close) goal.current = null
        dirty.current = true
      }
      const at: Record<string, Point> = {}
      for (const n of v.nodes) {
        const end = v.place.pos[n.id], p = shown.current[n.id]
        const far = p && placed.current && !calm.matches && Math.hypot(end.x - p.x, end.y - p.y) > 0.5
        at[n.id] = far ? { x: p.x + (end.x - p.x) * 0.16, y: p.y + (end.y - p.y) * 0.16 } : end
        if (far) dirty.current = true
        const el = els.current.get(n.id)
        if (el) { el.style.left = `${at[n.id].x}px`; el.style.top = `${at[n.id].y}px` }
      }
      shown.current = at
      const { x, y, k } = cam.current, dot = 26 * k
      world.current!.style.transform = `translate(${x}px, ${y}px) scale(${k})`
      stage.current!.style.backgroundPosition = `${x}px ${y}px`
      stage.current!.style.backgroundSize = `${dot}px ${dot}px`
      paint(canvas.current!.getContext('2d')!, v, at, cam.current, pulses.current, ts)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [])
  useEffect(() => { if (ready && size.W) { const t = setTimeout(() => { placed.current = true }, 100); return () => clearTimeout(t) } }, [ready, size.W])

  // Drag to move, wheel or pinch to zoom. Anything under 5 px is still a click.
  const fingers = useRef(new Map<number, Point>()), dragged = useRef(false), start = useRef<Point>({ x: 0, y: 0 })
  const spot = (e: { clientX: number; clientY: number }): Point => { const r = stage.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
  const down = (e: ReactPointerEvent) => {
    if (e.button !== 0) return
    if (!fingers.current.size) { dragged.current = false; start.current = spot(e) }
    fingers.current.set(e.pointerId, spot(e))
  }
  const move = (e: ReactPointerEvent) => {
    const before = fingers.current.get(e.pointerId), p = spot(e)
    if (!before) { if (e.pointerType !== 'touch' && !(e.target as Element).closest('.node')) setHover(wireAt(p, 10)); return }
    if (!dragged.current) {
      if (fingers.current.size < 2 && Math.hypot(p.x - start.current.x, p.y - start.current.y) < 5) return
      dragged.current = true; setMoved(true); setHover(null)
      stage.current!.setPointerCapture(e.pointerId)
    }
    const other = [...fingers.current].find(([id]) => id !== e.pointerId)?.[1]
    let c = goal.current ?? cam.current
    goal.current = null
    if (other) { // two fingers: zoom by how far apart they are, around the point between them
      const by = Math.hypot(p.x - other.x, p.y - other.y) / (Math.hypot(before.x - other.x, before.y - other.y) || 1)
      c = zoomAt(c, (p.x + other.x) / 2, (p.y + other.y) / 2, by)
      cam.current = { ...c, x: c.x + (p.x - before.x) / 2, y: c.y + (p.y - before.y) / 2 }
    } else cam.current = { ...c, x: c.x + p.x - before.x, y: c.y + p.y - before.y }
    fingers.current.set(e.pointerId, p)
    dirty.current = true
  }
  const up = (e: ReactPointerEvent) => { fingers.current.delete(e.pointerId) }
  useEffect(() => {
    const el = stage.current!
    const wheel = (e: WheelEvent) => { // React's onWheel can't stop the page from scrolling
      if ((e.target as Element).closest('.zoom')) return
      e.preventDefault()
      setMoved(true)
      const step = e.deltaMode === 1 ? 16 : 1, c = goal.current ?? cam.current, p = spot(e)
      goal.current = null
      cam.current = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? { ...c, x: c.x - e.deltaX * step }
        : zoomAt(c, p.x, p.y, Math.exp(-Math.max(-120, Math.min(120, e.deltaY * step)) * (e.ctrlKey ? 0.01 : 0.0016)))
      dirty.current = true
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  // The nearest wire within reach, in screen pixels (a finger gets more room than a mouse).
  const wireAt = (p: Point, reach: number) => {
    const { x, y, k } = cam.current
    let best = reach, key: string | null = null
    for (const l of snap.links) {
      const c = wire(latest.current, place.pos, l.a, l.b)
      if (!c) continue
      for (let i = 1; i < 40; i++) {
        const m = along(c, i / 40), d = Math.hypot(m.x * k + x - p.x, m.y * k + y - p.y)
        if (d < best) { best = d; key = l.key }
      }
    }
    return key
  }
  const ends = linkEnds(sel)
  const theirs = new Set(nodes.filter((n) => n.person && n.id === sel).map((n) => n.group)) // a person's own agents stay lit with them
  const run = nodes.find((n) => n.id === sel && !n.person)?.group // an agent's chat is with you, and its person belongs to it
  const touches = (id: string, group: string) => !sel || sel === id || (run !== undefined && nodes.some((n) => n.id === id && n.person && (n.label === me || n.group === run))) || theirs.has(group) || (ends ? ends.includes(id) : snap.links.some((l) => l.key === linkKey(id, sel)))

  return (
    <div className={linkEnds(hover) ? 'stage point' : 'stage'} ref={stage} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onPointerLeave={() => setHover(null)} onClickCapture={(e) => { if (dragged.current) { e.stopPropagation(); dragged.current = false } }}>
      <canvas ref={canvas} aria-hidden="true"
        onClick={(e) => onSelect(wireAt(spot(e), (e.nativeEvent as PointerEvent).pointerType === 'touch' ? 20 : 10))} />
      <div className="world" ref={world}>
        {nodes.map((n) => {
          const st = snap.status[n.id] ?? { status: 'idle', note: null }
          const off = live && !n.person && !online(n.agent, now), waiting = !n.person && !(live && !off) ? snap.waiting[n.id] ?? 0 : 0
          const answered = !off && !!snap.answered[n.id]
          const word = n.person ? '' : off ? 'offline' : answered ? 'answered' : st.status === 'idle' || !st.note ? STATUS[st.status].label : st.note
          return (
            <button key={n.id} type="button" ref={(el) => { if (el) els.current.set(n.id, el); else els.current.delete(n.id) }}
              className={['node', n.person ? 'person' : off ? 'off' : st.status, answered && 'answered', sel === n.id && 'sel', !touches(n.id, n.group) && 'dim'].filter(Boolean).join(' ')}
              style={{ '--t': tint[n.group] ?? '#A3A199' } as CSSProperties}
              aria-pressed={sel === n.id} title={[n.label, word].filter(Boolean).join(': ')}
              aria-label={n.person ? `${n.label}, person` : `${n.label}, ${off ? 'offline' : STATUS[st.status].label}${st.note && !off ? `: ${st.note}` : ''}${answered ? ', answered' : ''}${waiting ? `, ${waiting} waiting` : ''}`}
              onClick={() => onSelect(sel === n.id ? null : n.id)}
              onFocus={(e) => { // reached with the keyboard while out of view: move the camera to it
                const p = place.pos[n.id], { x, y, k } = cam.current, X = p.x * k + x, Y = p.y * k + y
                if (e.currentTarget.matches(':focus-visible') && (X < 40 || Y < 40 || X > size.W - 40 || Y > size.H - 60)) { setMoved(true); glide({ k, x: size.W / 2 - p.x * k, y: size.H / 2 - p.y * k }) }
              }}
              onPointerEnter={(e) => e.pointerType !== 'touch' && !fingers.current.size && setHover(n.id)} onPointerLeave={() => setHover(null)}>
              <span className="dot">{n.person && n.label[0].toUpperCase()}</span>
              <span className="lab"><span className="name">{n.person && n.label === me ? 'you' : n.label}</span>{projects && n.agent?.project && <span className="proj">{n.agent.project}</span>}{waiting > 0 && <span className="wait">{waiting} waiting</span>}{word && <span className="note">{word}</span>}</span>
            </button>
          )
        })}
      </div>
      <div className="zoom" role="group" aria-label="Board view" onPointerDown={(e) => e.stopPropagation()}>
        {!moved && <span className="hint">Drag to move, scroll to zoom</span>}
        <button type="button" className="filter" onClick={() => { setTidied(tidied + 1); fitAll() }} title="Rearrange so fewer wires cross">Tidy up</button>
        <button type="button" className="filter" onClick={fitAll} title="Show the whole board">Fit</button>
        <button type="button" className="filter" onClick={() => zoom(1 / 1.3)} aria-label="Zoom out">−</button>
        <button type="button" className="filter" onClick={() => zoom(1.3)} aria-label="Zoom in">+</button>
      </div>
    </div>
  )
}

// The last hour as bars, open while you look back. Drag, or let it play; t = null is live.
export function Timeline({ items, now, t, playing, onSeek, onPlay, onClose }: {
  items: Item[]; now: number; t: number | null; playing: boolean; onSeek: (t: number | null) => void; onPlay: () => void; onClose: () => void
}) {
  const bins = useMemo(() => {
    const list = Array.from({ length: 60 }, () => ({ n: 0, stuck: false }))
    for (const i of items) {
      const bin = list[Math.min(59, 59 - Math.floor((now - itemAt(i)) / 60_000))]
      if (!bin) continue
      bin.n++
      if (i.kind === 'status' && isStuck(i.s.status)) bin.stuck = true
    }
    return list
  }, [items, now])
  const max = Math.max(3, ...bins.map((b) => b.n)), ago = t === null ? 0 : Math.min(3600, (now - t) / 1000)
  const clock = new Date(t ?? now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  return (
    <section className="time" aria-label="Last hour">
      <button type="button" className="filter" onClick={onPlay} disabled={!items.length}>{playing ? 'Pause' : 'Play'}</button>
      <div className="track">
        <div className="bars" aria-hidden="true">
          {bins.map((b, i) => <i key={i} className={[b.stuck && 'stuck', (59 - i) * 60 < ago - 30 ? 'ahead' : ''].filter(Boolean).join(' ')} style={{ height: `${Math.sqrt(b.n / max) * 100}%` }} />)}
        </div>
        <input type="range" min={0} max={3600} step={5} value={3600 - ago} aria-label="Look back over the last hour" aria-valuetext={t === null ? 'live' : clock}
          onChange={(e) => { const s = 3600 - Number(e.target.value); onSeek(s < 10 ? null : Date.now() - s * 1000) }} />
      </div>
      <span className="mono clock">{clock}</span>
      <button type="button" className="filter" onClick={onClose}>{t === null ? 'Close' : 'Back to live'}</button>
    </section>
  )
}
