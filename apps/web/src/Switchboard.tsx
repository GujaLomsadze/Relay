import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { along, curve, layout, route, type Curve, type Place, type Point } from './layout.ts'
import { isStuck, itemAt, linkEnds, linkKey, online, type Item, type Node, type Snapshot, type Status } from './model.ts'

export type Pulse = { from: string; to: string; at: number; ms: number } // one message travelling along its cable

export const STATUS: Record<Status, { label: string; cls: string }> = {
  idle: { label: 'idle', cls: 'chip' },
  working: { label: 'working', cls: 'chip working' },
  needs_you: { label: 'needs you', cls: 'chip needs' },
  blocked: { label: 'blocked', cls: 'chip blocked' },
  done: { label: 'done', cls: 'chip done' },
}
const ICON: Record<Status | 'off', string> = {
  idle: 'M12 9.5a2.5 2.5 0 1 0 .01 0', working: 'M8 8l-4 4 4 4M16 8l4 4-4 4', needs_you: 'M12 5v9M12 19v.01',
  blocked: 'M7 7l10 10M17 7L7 17', done: 'M5 12.5l4.5 4.5L19 7.5', off: 'M7 12h10',
}
const Icon = ({ of }: { of: Status | 'off' }) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON[of]} /></svg>
const calm = matchMedia('(prefers-reduced-motion: reduce)')

// The camera: a board point p is drawn at p * k + (x, y).
type Camera = { x: number; y: number; k: number }
const MIN_ZOOM = 0.25, MAX_ZOOM = 2.5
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
  // Each person's patch of the panel.
  for (const group of new Set(v.nodes.map((n) => n.group))) {
    const pts = v.nodes.filter((n) => n.group === group).map((n) => pos[n.id])
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length, cy = pts.reduce((s, p) => s + p.y, 0) / pts.length
    pts.sort((p, q) => Math.atan2(p.y - cy, p.x - cx) - Math.atan2(q.y - cy, q.x - cx))
    ctx.beginPath()
    for (const p of pts) ctx.lineTo(p.x, p.y + 10)
    ctx.closePath()
    ctx.fillStyle = ctx.strokeStyle = '#17181c'; ctx.lineWidth = 116; ctx.stroke(); ctx.fill()
  }
  // Wires stay quiet and only glow for a minute or two after a message, so the live ones stand out.
  // Selecting something leaves just its own wires; pointing at something lights them up.
  const on = (key: string, a: string, b: string, f: string | null) => !!f && (key === f || a === f || b === f)
  const order = [...v.snap.links].sort((a, b) => Number(on(a.key, a.a, a.b, v.hover ?? v.sel)) - Number(on(b.key, b.a, b.b, v.hover ?? v.sel)))
  for (const l of order) {
    const c = wire(v, pos, l.a, l.b)
    if (!c) continue
    const lit = on(l.key, l.a, l.b, v.sel) || on(l.key, l.a, l.b, v.hover), faded = !!v.sel && !lit
    const heat = lit ? 1 : Math.min(1, Math.exp(-(v.now - l.last) / 60_000)) * 0.75, w = 1.5 + Math.min(l.n, 9) * 0.3
    ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7])
    if (!faded) { ctx.strokeStyle = '#0b0c0d'; ctx.lineWidth = w + 5; ctx.globalAlpha = 0.7; ctx.stroke() } // a gap where wires cross
    ctx.strokeStyle = `rgb(${78 + heat * 148},${77 + heat * 26},${76 - heat * 33})`
    ctx.lineWidth = lit ? w + 1 : w; ctx.globalAlpha = faded ? 0.18 : 1; ctx.stroke()
    ctx.globalAlpha = 1
  }
  // Messages: light with a tail.
  ctx.globalCompositeOperation = 'lighter'
  for (const p of pulses) {
    const c = wire(v, pos, p.from, p.to)
    if (!c) continue
    const k = Math.min(1, Math.max(0, (ts - p.at) / p.ms)), head = k < 0.5 ? 2 * k * k : 1 - 2 * (1 - k) * (1 - k)
    for (let i = 0; i < 20; i++) {
      const u = head - i * 0.013
      if (u <= 0.013) break
      const a = along(c, u), b = along(c, u - 0.013), z = 1 - i / 20
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y)
      ctx.strokeStyle = `rgba(226,103,43,${z * 0.28})`; ctx.lineWidth = 17 * z; ctx.stroke()
      ctx.strokeStyle = `rgba(255,196,160,${z * 0.9})`; ctx.lineWidth = 4.5 * z; ctx.stroke()
    }
    const h = along(c, head)
    ctx.fillStyle = '#fff4ea'; ctx.beginPath(); ctx.arc(h.x, h.y, 4.5, 0, 7); ctx.fill()
  }
  ctx.globalCompositeOperation = 'source-over'
  // The wire you point at says whose it is, at the same size however far you zoomed.
  const link = v.snap.links.find((l) => l.key === (v.hover ?? v.sel)), c = link && wire(v, pos, link.a, link.b)
  if (link && c) {
    const m = along(c, 0.5), text = `${link.a} and ${link.b}: ${link.n} ${link.n === 1 ? 'message' : 'messages'}`
    ctx.setTransform(d, 0, 0, d, 0, 0)
    ctx.font = '600 13px "Schibsted Grotesk", sans-serif'
    const w = ctx.measureText(text).width + 20, x = Math.max(w / 2 + 4, Math.min(v.W - w / 2 - 4, m.x * cam.k + cam.x)), y = m.y * cam.k + cam.y
    ctx.fillStyle = '#EDEBE5'; ctx.beginPath(); ctx.roundRect(x - w / 2, y - 14, w, 28, 14); ctx.fill()
    ctx.fillStyle = '#141413'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y + 1)
  }
}

// ready: history has loaded, so the wires are known. look: an agent to bring into view (picked outside the board).
export function Switchboard({ nodes, snap, live, ready, now, me, sel, look, onSelect, pulses }: {
  nodes: Node[]; snap: Snapshot; live: boolean; ready: boolean; now: number; me: string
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
    .map((l) => [l.key, route(l.a, l.b, place.pos)])), [place, wireKeys])

  const latest = useRef<Scene>(null!)
  const dirty = useRef(true)
  latest.current = { nodes, snap, place, wires, sel, hover, now, W: size.W, H: size.H }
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
      ?.animate([{ boxShadow: '0 0 0 0 #ffd9c4' }, { boxShadow: '0 0 0 20px #e2672b00' }], { duration: 600, easing: 'ease-out' })
    const frame = (ts: number) => {
      raf = requestAnimationFrame(frame)
      const v = latest.current
      if (!v.W) return
      if (calm.matches) pulses.current = []
      const landed = pulses.current.filter((p) => ts - p.at >= p.ms)
      if (landed.length) {
        pulses.current = pulses.current.filter((p) => ts - p.at < p.ms)
        landed.forEach((p) => flash(p.to))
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
  const touches = (id: string) => !sel || sel === id || (ends ? ends.includes(id) : snap.links.some((l) => l.key === linkKey(id, sel)))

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
          const word = n.person ? '' : off ? 'offline' : answered ? 'answered, waiting for it' : st.status === 'idle' || !st.note ? STATUS[st.status].label : st.note
          return (
            <button key={n.id} type="button" ref={(el) => { if (el) els.current.set(n.id, el); else els.current.delete(n.id) }}
              className={['node', n.person ? 'person' : off ? 'off' : st.status, answered && 'answered', sel === n.id && 'sel', !touches(n.id) && 'dim'].filter(Boolean).join(' ')}
              aria-pressed={sel === n.id} title={word || undefined}
              aria-label={n.person ? `${n.label}, person` : `${n.label}, ${off ? 'offline' : STATUS[st.status].label}${st.note && !off ? `: ${st.note}` : ''}${answered ? ', answered' : ''}${waiting ? `, ${waiting} waiting` : ''}`}
              onClick={() => onSelect(sel === n.id ? null : n.id)}
              onFocus={(e) => { // reached with the keyboard while out of view: move the camera to it
                const p = place.pos[n.id], { x, y, k } = cam.current, X = p.x * k + x, Y = p.y * k + y
                if (e.currentTarget.matches(':focus-visible') && (X < 40 || Y < 40 || X > size.W - 40 || Y > size.H - 60)) { setMoved(true); glide({ k, x: size.W / 2 - p.x * k, y: size.H / 2 - p.y * k }) }
              }}
              onPointerEnter={(e) => e.pointerType !== 'touch' && !fingers.current.size && setHover(n.id)} onPointerLeave={() => setHover(null)}>
              <span className="jack">{n.person ? n.label[0].toUpperCase() : <Icon of={off ? 'off' : st.status} />}</span>
              {waiting > 0 && <span className="wait">{waiting} waiting</span>}
              <span className="lab"><span className="mono">{n.label}{n.person && n.label === me ? ' (you)' : ''}</span>{word && <span className="note">{word}</span>}</span>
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

export function LampKey() {
  return (
    <ul className="key" aria-label="What the lamps mean">
      {(['needs_you', 'blocked', 'working', 'done', 'idle', 'off'] as const).map((s) => (
        <li key={s} className={s}><Icon of={s} />{s === 'off' ? 'offline' : STATUS[s].label}</li>
      ))}
    </ul>
  )
}

// The last hour as bars. Drag to look back, or play it; t = null is live.
export function Timeline({ items, now, t, playing, onSeek, onPlay }: {
  items: Item[]; now: number; t: number | null; playing: boolean; onSeek: (t: number | null) => void; onPlay: () => void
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
      <button type="button" className="filter" onClick={onPlay} disabled={!items.length}>{playing ? 'Pause' : t === null ? '▶ Replay last hour' : '▶ Play'}</button>
      <div className="track">
        <div className="bars" aria-hidden="true">
          {bins.map((b, i) => <i key={i} className={[b.stuck && 'stuck', (59 - i) * 60 < ago - 30 ? 'ahead' : ''].filter(Boolean).join(' ')} style={{ height: `${Math.sqrt(b.n / max) * 100}%` }} />)}
        </div>
        <input type="range" min={0} max={3600} step={5} value={3600 - ago} aria-label="Look back over the last hour" aria-valuetext={t === null ? 'live' : clock}
          onChange={(e) => { const s = 3600 - Number(e.target.value); onSeek(s < 10 ? null : Date.now() - s * 1000) }} />
      </div>
      <span className="mono clock">{clock}</span>
      <button type="button" className={t === null ? 'filter islive' : 'primary small'} onClick={() => onSeek(null)} disabled={t === null}>{t === null ? '● Live' : 'Back to live'}</button>
    </section>
  )
}
