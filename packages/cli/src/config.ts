import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

// One file per machine: which Relay server, who you are, and a token + read cursor per agent.
// key: this machine's key on a Relay with sign-in (relay login), needed to add agents there.
// project: '' = tied to none, undefined = registered before projects existed.
export type AgentCfg = { token: string; read: number; project?: string }
export type Config = { server?: string; owner?: string; key?: string; agents: Record<string, AgentCfg> }

export const configPath = () => process.env.RELAY_CONFIG ?? join(homedir(), '.relay', 'config.json')

export function load(): Config {
  try {
    return JSON.parse(readFileSync(configPath(), 'utf8'))
  } catch (e: any) {
    if (e.code === 'ENOENT') return { agents: {} }
    throw e
  }
}

// Re-read before writing so two sessions on one machine don't undo each other's changes.
// shortcut: not atomic across processes; fine for a handful of sessions, use a lock file if it ever bites.
export function update(change: (c: Config) => void): Config {
  const c = load()
  change(c)
  const p = configPath()
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 })
  writeFileSync(p, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 }) // holds agent tokens
  return c
}
