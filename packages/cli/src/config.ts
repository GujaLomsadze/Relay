import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

// One file per machine: which Relay server, who you are, and a token + read cursor per agent.
// key: this machine's key on a Relay with sign-in (relay login), needed to add agents there.
// project: '' = tied to none, undefined = registered before projects existed.
export type AgentCfg = { token: string; read: number; project?: string }
type Login = { server?: string; owner?: string; key?: string; agents: Record<string, AgentCfg> }
export type Config = Login & { others?: Login[] } // others: Relays you were logged in to before, for when you come back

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
// Written whole or not at all: a half-written file would lose the tokens, which the server shows only once.
// shortcut: not atomic across processes; fine for a handful of sessions, use a lock file if it ever bites.
export function update(change: (c: Config) => void): Config {
  const c = load()
  change(c)
  const p = configPath()
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 })
  const tmp = `${p}.${process.pid}`
  writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 }) // holds agent tokens
  renameSync(tmp, p)
  return c
}

// relay.example.com, http://host:7788/ and http://host:7788 are the server's address however you type it.
export const serverUrl = (s: string) => new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`).origin

// Agents belong to one server and, with sign-in, one person. Logging in elsewhere sets them aside; coming back finds them again.
export function logIn(c: Config, server: string, owner: string, key?: string) {
  const at = (l: Login) => !!l.server && serverUrl(l.server) === server && (!key || l.owner === owner)
  if (!at(c)) {
    const { others = [], ...old } = c
    const back = others.find(at)
    c.agents = back?.agents ?? {}
    c.others = [...others.filter((l) => l !== back), ...(old.server && Object.keys(old.agents).length ? [old] : [])]
  }
  c.server = server; c.owner = owner
  if (key) c.key = key; else delete c.key
}
