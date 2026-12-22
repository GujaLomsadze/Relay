import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { HOUR, itemAt, layout, linkEnds, linkKey, online, type Item, type Node, type Point, type Snapshot, type Status } from './model.ts'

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

// Cables hang between two nodes like patch cords (a cubic Bézier: x,y of both ends and both handles).
type Curve = [number, number, number, number, number, number, number, number]
function curve(p: Point, q: Point): Curve {
  const dx = q.x - p.x, dy = q.y - p.y, sag = Math.min(95, Math.hypot(dx, dy) * 0.26)
  return [p.x, p.y, p.x + dx * 0.22, p.y + dy * 0.22 + sag, p.x + dx * 0.78, p.y + dy * 0.78 + sag, q.x, q.y]
}
function along(c: Curve, t: number): Point {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t
  return { x: a * c[0] + b * c[2] + d * c[4] + e * c[6], y: a * c[1] + b * c[3] + d * c[5] + e * c[7] }
}

type View = { nodes: Node[]; snap: Snapshot; pos: Record<string, Point>; focus: string | null; now: number; W: number; H: number }

function paint(ctx: CanvasRenderingContext2D, v: View, pulses: Pulse[], ts: number) {
  const { pos, focus, W } = v
  ctx.clearRect(0, 0, v.W, v.H)
  ctx.lineCap = ctx.lineJoin = 'round'
  // Each person's patch of the panel, with a dotted line to every agent they run.
  for (const group of new Set(v.nodes.map((n) => n.group))) {
    const members = v.nodes.filter((n) => n.group === group), hub = members.find((n) => n.person)
    const pts = members.filter((n) => !n.person || members.length < 4).map((n) => pos[n.id]) // a ring's middle would dent its outline
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length, cy = pts.reduce((s, p) => s + p.y, 0) / pts.length
    pts.sort((p, q) => Math.atan2(p.y - cy, p.x - cx) - Math.atan2(q.y - cy, q.x - cx))
    ctx.beginPath()
    for (const p of pts) ctx.lineTo(p.x, p.y + 8)
    ctx.closePath()
    ctx.fillStyle = ctx.strokeStyle = '#17181c'; ctx.lineWidth = W < 600 ? 78 : 96; ctx.stroke(); ctx.fill()
    if (!hub) continue
    ctx.setLineDash([2, 7]); ctx.lineWidth = 1.5; ctx.strokeStyle = '#4a4943'
    for (const n of members) { ctx.beginPath(); ctx.moveTo(pos[n.id].x, pos[n.id].y); ctx.lineTo(pos[hub.id].x, pos[hub.id].y); ctx.stroke() }
    ctx.setLineDash([])
  }
  // Cables: thicker with more messages, warmer the more recent the last one.
  for (const l of v.snap.links) {
    if (l.a === l.b || !pos[l.a] || !pos[l.b]) continue // an end that is hidden, revoked or deleted
    const c = curve(pos[l.a], pos[l.b]), lit = !focus || l.key === focus || l.a === focus || l.b === focus
    const heat = Math.min(1, Math.exp(-(v.now - l.last) / (HOUR / 4))), w = 1.6 + Math.min(l.n, 9) * 0.55
    ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7])
    ctx.strokeStyle = '#0b0c0d'; ctx.lineWidth = w + 4; ctx.globalAlpha = lit ? 0.8 : 0.2; ctx.stroke()
    ctx.strokeStyle = `rgb(${96 + heat * 130},${92 + heat * 11},${86 - heat * 43})`
    ctx.lineWidth = l.key === focus ? w + 2 : w; ctx.globalAlpha = lit ? 0.5 + heat * 0.45 : 0.12; ctx.stroke()
    ctx.globalAlpha = 1
  }
  // Messages: light with a tail.
  ctx.globalCompositeOperation = 'lighter'
  for (const p of pulses) {
    if (p.from === p.to || !pos[p.from] || !pos[p.to]) continue
    const c = curve(pos[p.from], pos[p.to]), k = Math.min(1, Math.max(0, (ts - p.at) / p.ms))
    const head = k < 0.5 ? 2 * k * k : 1 - 2 * (1 - k) * (1 - k)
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
  // The cable you point at says whose it is.
  const link = v.snap.links.find((l) => l.key === focus)
  if (link && pos[link.a] && pos[link.b]) {
    const m = along(curve(pos[link.a], pos[link.b]), 0.5), text = `${link.a} and ${link.b}: ${link.n}`
    ctx.font = '600 13px "Schibsted Grotesk", sans-serif'
    const w = ctx.measureText(text).width + 20, x = Math.max(w / 2 + 4, Math.min(W - w / 2 - 4, m.x))
    ctx.fillStyle = '#EDEBE5'; ctx.beginPath(); ctx.roundRect(x - w / 2, m.y - 14, w, 28, 14); ctx.fill()
    ctx.fillStyle = '#141413'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, m.y + 1)
  }
}

export function Switchboard({ nodes, snap, live, now, me, sel, onSelect, pulses }: {
  nodes: Node[]; snap: Snapshot; live: boolean; now: number; me: string
  sel: string | null; onSelect: (sel: string | null) => void; pulses: RefObject<Pulse[]>
}) {
  const wrap = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null)
  const els = useRef(new Map<string, HTMLButtonElement>())
  const shown = useRef<Record<string, Point>>({}) // where nodes are drawn now; they glide to a new place when the layout changes
  const [size, setSize] = useState({ W: 0, H: 0 })
  const [hover, setHover] = useState<string | null>(null)

  useEffect(() => {
    // On small screens the page scrolls and the board is as tall as it needs, so its own height can't be the input.
    const ro = new ResizeObserver(([e]) => setSize({ W: e.contentRect.width, H: innerWidth <= 900 ? 520 : e.contentRect.height }))
    ro.observe(wrap.current!)
    return () => ro.disconnect()
  }, [])
  const ids = nodes.map((n) => `${n.id} ${n.group}`).join('\n')
  const place = useMemo(() => layout(nodes, me, size.W, size.H), [ids, me, size])

  const latest = useRef<View>(null!)
  const dirty = useRef(true)
  latest.current = { nodes, snap, pos: place.pos, focus: hover ?? sel, now, W: size.W, H: place.height }
  useEffect(() => { dirty.current = true })

  useEffect(() => {
    if (!size.W) return
    const c = canvas.current!, d = Math.min(devicePixelRatio || 1, 2)
    c.width = size.W * d; c.height = place.height * d
    c.getContext('2d')!.setTransform(d, 0, 0, d, 0, 0)
    dirty.current = true
  }, [size.W, place.height])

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
      const at: Record<string, Point> = {}
      for (const n of v.nodes) {
        const goal = v.pos[n.id]
        if (!goal) { dirty.current = true; return } // nodes changed a moment before the layout did
        const p = shown.current[n.id], far = p && Math.hypot(goal.x - p.x, goal.y - p.y) > 0.5
        at[n.id] = far && !calm.matches ? { x: p.x + (goal.x - p.x) * 0.16, y: p.y + (goal.y - p.y) * 0.16 } : goal
        if (at[n.id] !== goal) dirty.current = true
        const el = els.current.get(n.id)
        if (el) { el.style.left = `${at[n.id].x}px`; el.style.top = `${at[n.id].y}px`; el.style.visibility = 'visible' }
      }
      shown.current = at
      paint(canvas.current!.getContext('2d')!, { ...v, pos: at }, pulses.current, ts)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [])

  // The nearest cable within reach of the pointer (a finger gets more room than a mouse).
  const cableAt = (e: { clientX: number; clientY: number }, reach: number) => {
    const r = canvas.current!.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top
    let best = reach, key: string | null = null
    for (const l of snap.links) {
      const p = place.pos[l.a], q = place.pos[l.b]
      if (!p || !q || l.a === l.b) continue
      const c = curve(p, q)
      for (let i = 1; i < 40; i++) {
        const m = along(c, i / 40), d = Math.hypot(m.x - x, m.y - y)
        if (d < best) { best = d; key = l.key }
      }
    }
    return key
  }
  const focus = hover ?? sel, ends = linkEnds(focus)
  const touches = (id: string) => !focus || focus === id || (ends ? ends.includes(id) : snap.links.some((l) => l.key === linkKey(id, focus)))

  return (
    <div className="stage" ref={wrap}>
      <div className="board" style={{ height: place.height }}>
        <canvas ref={canvas} aria-hidden="true" style={{ cursor: linkEnds(hover) ? 'pointer' : undefined }}
          onPointerMove={(e) => e.pointerType !== 'touch' && setHover(cableAt(e, 11))} onPointerLeave={() => setHover(null)}
          onClick={(e) => onSelect(cableAt(e, (e.nativeEvent as PointerEvent).pointerType === 'touch' ? 20 : 11))} />
        {nodes.map((n) => {
          const st = snap.status[n.id] ?? { status: 'idle', note: null }
          const off = live && !n.person && !online(n.agent, now), waiting = !n.person && !(live && !off) ? snap.waiting[n.id] ?? 0 : 0
          const word = n.person ? '' : off ? 'offline' : st.status === 'idle' || !st.note ? STATUS[st.status].label : st.note
          return (
            <button key={n.id} type="button" ref={(el) => { if (el) els.current.set(n.id, el); else els.current.delete(n.id) }}
              className={['node', n.person ? 'person' : off ? 'off' : st.status, sel === n.id && 'sel', !touches(n.id) && 'dim'].filter(Boolean).join(' ')}
              aria-pressed={sel === n.id} title={word || undefined}
              aria-label={n.person ? `${n.label}, person` : `${n.label}, ${off ? 'offline' : STATUS[st.status].label}${st.note && !off ? `: ${st.note}` : ''}${waiting ? `, ${waiting} waiting` : ''}`}
              onClick={() => onSelect(sel === n.id ? null : n.id)}
              onPointerEnter={(e) => e.pointerType !== 'touch' && setHover(n.id)} onPointerLeave={() => setHover(null)}>
              <span className="jack">{n.person ? n.label[0].toUpperCase() : <Icon of={off ? 'off' : st.status} />}</span>
              {waiting > 0 && <span className="wait">{waiting} waiting</span>}
              <span className="lab"><span className="mono">{n.label}{n.person && n.label === me ? ' (you)' : ''}</span>{word && <span className="note">{word}</span>}</span>
            </button>
          )
        })}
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
      if (i.kind === 'status' && (i.s.status === 'needs_you' || i.s.status === 'blocked')) bin.stuck = true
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
