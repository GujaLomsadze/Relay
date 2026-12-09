import type { MiddlewareHandler } from 'hono'

// The one place that knows how humans sign in to the dashboard.
// Adding passkey or entra = a new mode here; routes only ever use requireHuman.
// Agents never use this: they always authenticate with their own bearer token (see app.ts).
export type AuthMode = 'none'

export function authMode(value = process.env.RELAY_AUTH ?? 'none'): AuthMode {
  if (value !== 'none') throw new Error(`RELAY_AUTH=${value} is not implemented yet (supported: none)`)
  return value
}

export function requireHuman(_mode: AuthMode): MiddlewareHandler {
  // mode "none": the network is the protection, everyone who can reach us is welcome.
  return async (_c, next) => { await next() }
}

// Open mode must not face the internet by accident.
export function isPrivateHost(host: string): boolean {
  if (host === 'localhost' || host === '::1') return true
  const p = host.split('.').map(Number)
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  return p[0] === 127 || p[0] === 10
    || (p[0] === 192 && p[1] === 168)
    || (p[0] === 172 && p[1] >= 16 && p[1] <= 31)
    || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) // Tailscale / CGNAT
}
