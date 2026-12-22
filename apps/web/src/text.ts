import type { Status } from './model.ts'

export const STATUS: Record<Status, { label: string; cls: string }> = {
  idle: { label: 'idle', cls: 'chip' },
  working: { label: 'working', cls: 'chip working' },
  needs_you: { label: 'needs you', cls: 'chip needs' },
  blocked: { label: 'blocked', cls: 'chip blocked' },
  done: { label: 'done', cls: 'chip done' },
}

export const time = (iso: string | number) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
export const ago = (iso: string | null, now: number) => {
  if (!iso) return 'never seen'
  const m = Math.round((now - Date.parse(iso)) / 60000)
  return m < 1 ? 'seen just now' : m < 60 ? `seen ${m}m ago` : m < 1440 ? `seen ${Math.round(m / 60)}h ago` : `seen ${Math.round(m / 1440)}d ago`
}
export const since = (t: number, now: number) => {
  const m = Math.floor((now - t) / 60000)
  return m < 1 ? 'now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`
}
export const problem = (e: unknown) => (e as Error).name === 'NotAllowedError' ? 'Cancelled or timed out. Try again.' : (e as Error).message
