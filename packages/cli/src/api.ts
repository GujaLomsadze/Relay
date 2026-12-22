export type Message = { id: number; sender: string; recipient: string; thread: string | null; body: string; created_at: string }
export type Peer = { name: string; owner: string; project?: string | null; role: string | null; human?: boolean; status: string; note: string | null; last_seen: string | null }

// An agent counts as online if it touched the server recently (relay mcp polls every 2 s).
export const ONLINE_MS = 15_000
export const isOnline = (p: Pick<Peer, 'last_seen'>, now = Date.now()) => !!p.last_seen && now - Date.parse(p.last_seen) < ONLINE_MS

// Tiny client for the Relay HTTP API. Throws with the server's error text on failure.
export async function api<T = any>(server: string, path: string, opts: { token?: string; json?: unknown } = {}): Promise<T> {
  const res = await fetch(new URL(path, server), {
    method: opts.json === undefined ? 'GET' : 'POST',
    headers: {
      ...(opts.json !== undefined && { 'content-type': 'application/json' }),
      ...(opts.token && { authorization: `Bearer ${opts.token}` }),
    },
    body: opts.json === undefined ? undefined : JSON.stringify(opts.json),
  }).catch(() => { throw new Error(`no answer from ${server}. Is Relay running there? On this machine: relay serve`) })
  const data: any = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error ?? `${res.status} ${res.statusText}`), { status: res.status })
  return data
}

export const formatMessage = (m: Message) =>
  `#${m.id} from @${m.sender}${m.thread ? ` (thread ${m.thread})` : ''} at ${new Date(m.created_at).toLocaleString()}\n${m.body}`

// "@reviewer  ● online · working: PR #212 · Reviews PRs · via guja"
export const formatPeer = (p: Peer, me?: string) =>
  p.human ? `@${p.name} · person (writes from the dashboard)` : [`@${p.name}`, isOnline(p) ? '● online' : '○ offline', p.status + (p.note ? `: ${p.note}` : ''), p.role, p.project && `project ${p.project}`, p.owner && `via ${p.owner}${p.owner === me ? ' (you)' : ''}`]
    .filter(Boolean).join(' · ')
