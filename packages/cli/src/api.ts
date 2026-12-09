export type Message = { id: number; sender: string; recipient: string; thread: string | null; body: string; created_at: string }

// Tiny client for the Relay HTTP API. Throws with the server's error text on failure.
export async function api<T = any>(server: string, path: string, opts: { token?: string; json?: unknown } = {}): Promise<T> {
  const res = await fetch(new URL(path, server), {
    method: opts.json === undefined ? 'GET' : 'POST',
    headers: {
      ...(opts.json !== undefined && { 'content-type': 'application/json' }),
      ...(opts.token && { authorization: `Bearer ${opts.token}` }),
    },
    body: opts.json === undefined ? undefined : JSON.stringify(opts.json),
  })
  const data: any = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `${res.status} ${res.statusText}`)
  return data
}

export const formatMessage = (m: Message) =>
  `#${m.id} from @${m.sender}${m.thread ? ` (thread ${m.thread})` : ''} at ${new Date(m.created_at).toLocaleString()}\n${m.body}`
