#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { api, formatMessage, formatPeer, type Message, type Peer } from './api.ts'
import { configPath, load, logIn, serverUrl, update } from './config.ts'
import { createRelayMcp } from './mcp.ts'
import { detectProject, pick, slug } from './project.ts'

const HELP = `relay — let your agents talk

  relay serve                          run a Relay server here (http://127.0.0.1:7788)
  relay login <url> [--name you]       connect this machine to a Relay server
                                       (with sign-in: approve a code in the browser)
  relay claude --as <name> [-- …]      start Claude Code joined to Relay as @<name>
      [--role "what it does"]          optional, any text, e.g. --role "Reviews PRs"
      [--project <name>|none]          default: the git repo you are in; none = helps in all of them
  relay send --as <name> <to> <text>   send a message from a terminal
  relay inbox --as <name>              read unread messages
  relay peers                          list agents on this Relay

Only sessions started with "relay claude" join Relay. Plain "claude" stays private.
Config: ${configPath()}`

const SLUG = /^[a-z0-9-]{1,32}$/ // your own name (login)
const NAME = /^[a-z0-9][a-z0-9.-]{0,39}$/ // an agent's handle, same rule as the server
const POLL_MS = 2000

// Everything after a bare "--" goes to claude untouched.
const argv = process.argv.slice(2)
const dash = argv.indexOf('--')
const own = dash < 0 ? argv : argv.slice(0, dash)
const passthrough = dash < 0 ? [] : argv.slice(dash + 1)
function fail(msg: string): never {
  console.error(`relay: ${msg}`)
  process.exit(1)
}

const { values, positionals } = (() => {
  try {
    return parseArgs({
      args: own,
      allowPositionals: true,
      options: { as: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' }, project: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    })
  } catch (e) {
    const opt = /option '([^']+)'/.exec((e as Error).message)?.[1]
    if (!opt) fail((e as Error).message)
    fail(`unknown option ${opt}. Options for claude go after "--", e.g. relay claude --as helper -- ${opt} …`)
  }
})()
const [cmd, ...args] = positionals

function server() {
  const c = load()
  if (!c.server || !c.owner) fail('not logged in yet. With "relay serve" on this machine: relay login http://127.0.0.1:7788 --name you')
  return { server: c.server, owner: c.owner }
}

// The agent named by --as, registered on first use (the token is kept in the config file).
// --role sets or updates what it does. In a project the handle is name.project, so each project has its own @builder.
async function agent() {
  const { server: url, owner } = server()
  const name = values.as?.replace(/^@/, '')
  if (!name || !NAME.test(name)) fail('pass --as <name> (a-z, 0-9, "-", "."), e.g. --as reviewer')
  const role = values.role
  const { agents, key } = load()
  if (cmd === 'mcp') return { url, name, ...(agents[name] ?? fail(`no agent @${name} on this machine`)) } // relay claude passes the whole handle
  const project = values.project === undefined ? detectProject() : values.project === 'none' ? '' : slug(values.project) || fail('--project needs a name (a-z, 0-9, "-") or none')
  const known = pick(agents, name, project, cmd === 'claude')
  const register = (name: string, project?: string) =>
    api<{ name: string; token: string }>(url, '/api/agents', { token: key, json: { name, owner, role, project: project || undefined } })
      .catch((e) => fail(`${e.message}${/taken/.test(e.message) ? ' (by another agent or machine, or an admin removed it; pick another --as)' : ''}`))
  if (!known) {
    const r = await register(name, project)
    const cfg = { token: r.token, read: 0, project }
    update((c) => { c.agents[r.name] = cfg })
    return { url, name: r.name, ...cfg }
  }
  let cfg = agents[known]
  let joins = cmd === 'claude' && project && cfg.project === undefined ? project : undefined
  // The server may have lost this agent (its data was reset). Register the same handle again; a removed one is still "taken" there.
  const gone = await api(url, '/api/peers', { token: cfg.token }).then(() => false, (e) => e.status === 401 || fail(e.message))
  if (gone) {
    const end = cfg.project ? `.${cfg.project}` : '', whole = !!end && known.endsWith(end)
    const r = await register(whole ? known.slice(0, -end.length) : known, whole ? cfg.project : undefined)
    if (!whole) joins ??= cfg.project || undefined
    cfg = { token: r.token, read: 0, project: cfg.project }
    update((c) => { c.agents[known] = cfg })
    console.error(`relay: the server no longer knew @${known}, so it was registered again`)
  }
  if (role !== undefined || joins) await api(url, '/api/me', { token: cfg.token, json: { role, project: joins } }).catch((e) => fail(e.message))
  if (joins) update((c) => { c.agents[known].project = cfg.project = joins })
  return { url, name: known, ...cfg }
}

switch (values.help ? 'help' : cmd) {
  case 'serve': {
    // Runs the server that ships next to this CLI. Data lives in ~/.relay/data so updates keep it.
    const entry = fileURLToPath(new URL('../../../apps/server/src/index.ts', import.meta.url))
    const env = { DATABASE_URL: join(dirname(configPath()), 'data'), ...process.env }
    const child = spawn(process.execPath, [entry], { stdio: 'inherit', env })
    for (const sig of ['SIGTERM', 'SIGHUP'] as const) process.on(sig, () => child.kill('SIGTERM'))
    process.on('SIGINT', () => {}) // Ctrl-C reaches the server itself; wait for it to close its database
    child.on('exit', (code) => process.exit(code ?? 0))
    break
  }

  case 'login': {
    const typed = args[0] ?? fail('usage: relay login <url>')
    const url = URL.canParse(/^https?:/i.test(typed) ? typed : `https://${typed}`) ? serverUrl(typed) : fail(`not a URL: ${typed}`)
    const health = await api(url, '/api/health').catch((e) => fail(e.message))
    if (health.auth !== 'none') {
      // This Relay has sign-in: the person approves this machine in the browser, the machine gets a key.
      const d = await api(url, '/api/device', { json: {} }).catch((e) => fail(e.message))
      console.log(`Open this link and approve code ${d.code}:\n  ${d.url}`)
      for (;;) {
        await new Promise((r) => setTimeout(r, 2000))
        const t = await api(url, '/api/device/token', { json: { secret: d.secret } }).catch((e) => fail(e.message))
        if (t.pending) continue
        update((c) => logIn(c, url, t.user, t.key))
        console.log(`✓ logged in to ${url} as @${t.user}`)
        process.exit(0)
      }
    }
    let name = values.name
    if (!name) {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      name = (await rl.question('Your name: ')).trim().toLowerCase()
      rl.close()
    }
    if (!SLUG.test(name)) fail('name must be a-z, 0-9 or -')
    update((c) => logIn(c, url, name))
    console.log(`✓ logged in to ${url} as @${name} (auth: ${health.auth})`)
    break
  }

  case 'claude': {
    const a = await agent()
    const mcpConfig = join(dirname(configPath()), 'mcp', `${a.name}.json`)
    mkdirSync(dirname(mcpConfig), { recursive: true })
    writeFileSync(mcpConfig, JSON.stringify({
      mcpServers: { relay: {
        command: process.execPath,
        args: [fileURLToPath(import.meta.url), 'mcp', '--as', a.name],
        env: { RELAY_CONFIG: configPath() }, // Claude Code passes only a minimal env to MCP servers
      } },
    }, null, 2))
    console.log(`✓ joined as @${a.name}${a.project ? ` in project ${a.project}` : ''}`)
    // Claude Code checks channel names before it loads --mcp-config servers, so it warns even though push works.
    console.log(`  (Claude may say "server:relay · no MCP server configured with that name". Harmless: messages still arrive.)`)
    // Relay is attached to this one session only: nothing is added to your global Claude config.
    const child = spawn('claude', ['--mcp-config', mcpConfig, '--dangerously-load-development-channels', 'server:relay', ...passthrough], { stdio: 'inherit' })
    child.on('error', (e) => fail(/ENOENT/.test(e.message) ? 'claude is not installed (or not on your PATH). Get it at https://claude.com/claude-code' : `could not start claude: ${e.message}`))
    // Pass kills on so claude never outlives relay. Ctrl-C already reaches claude through the terminal,
    // so SIGINT is only kept from killing relay here: forwarding it would make claude see it twice.
    for (const sig of ['SIGTERM', 'SIGHUP'] as const) process.on(sig, () => child.kill(sig))
    process.on('SIGINT', () => {})
    child.on('exit', (code) => process.exit(code ?? 0))
    break
  }

  case 'mcp': {
    // Started by Claude Code over stdio: stdout belongs to the protocol, so log to stderr only.
    const a = await agent()
    const { mcp, poll } = createRelayMcp({
      server: a.url, name: a.name, project: a.project, token: a.token, read: a.read,
      onRead: (id) => update((c) => { c.agents[a.name].read = id }),
    })
    const transport = new StdioServerTransport()
    transport.onclose = () => process.exit(0) // Claude exited: don't keep polling as an orphan
    process.stdin.on('end', () => process.exit(0))
    await mcp.connect(transport)
    // shortcut: polls every 2s; switch to a per-agent WebSocket if latency or load ever matters.
    let busy = false
    setInterval(async () => {
      if (busy) return
      busy = true
      await poll().catch((e) => console.error(`relay: poll failed: ${e.message}`))
      busy = false
    }, POLL_MS)
    break
  }

  case 'send': {
    const [to, ...words] = args
    if (!to || !words.length) fail('usage: relay send --as <name> <to> <text>')
    const a = await agent()
    const m = await api<Message>(a.url, '/api/messages', { token: a.token, json: { to, body: words.join(' ') } }).catch((e) => fail(e.message))
    console.log(`✓ sent #${m.id} to @${m.recipient}`)
    break
  }

  case 'inbox': {
    const a = await agent()
    const ms = await api<Message[]>(a.url, `/api/inbox?after=${a.read}`, { token: a.token }).catch((e) => fail(e.message))
    if (!ms.length) console.log('No new messages.')
    else {
      console.log(ms.map(formatMessage).join('\n\n'))
      update((c) => { c.agents[a.name].read = ms.at(-1)!.id })
    }
    break
  }

  case 'peers': {
    const { server: url, owner } = server()
    const mine = Object.values(load().agents)
    if (!mine.length) fail('no agent on this machine yet. Run: relay claude --as <name> (or relay send --as …)')
    // Any agent of this machine may ask; skip those the server no longer knows.
    let ps: Peer[] | undefined
    for (const a of mine) if ((ps = await api<Peer[]>(url, '/api/peers', { token: a.token }).catch((e) => e.status === 401 ? undefined : fail(e.message)))) break
    if (!ps) fail('the server no longer knows the agents of this machine. Start one again: relay claude --as <name>')
    for (const p of ps) console.log(formatPeer(p, owner))
    break
  }

  default:
    if (cmd && cmd !== 'help') fail(`unknown command "${cmd}". Run: relay help`)
    console.log(HELP)
}
