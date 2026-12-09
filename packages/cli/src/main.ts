#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { api, formatMessage, type Message } from './api.ts'
import { configPath, load, update } from './config.ts'
import { createRelayMcp } from './mcp.ts'

const HELP = `relay — let your agents talk

  relay serve                          run a Relay server here (http://127.0.0.1:7777)
  relay login <url> [--name you]       connect this machine to a Relay server
  relay claude --as <label> [-- …]     start Claude Code joined to Relay as @you.<label>
  relay send --as <label> <to> <text>  send a message from a terminal
  relay inbox --as <label>             read unread messages
  relay peers                          list agents on this Relay

Only sessions started with "relay claude" join Relay. Plain "claude" stays private.
Config: ${configPath()}`

const SLUG = /^[a-z0-9-]{1,32}$/
const POLL_MS = 2000

// Everything after a bare "--" goes to claude untouched.
const argv = process.argv.slice(2)
const dash = argv.indexOf('--')
const own = dash < 0 ? argv : argv.slice(0, dash)
const passthrough = dash < 0 ? [] : argv.slice(dash + 1)
const { values, positionals } = parseArgs({
  args: own,
  allowPositionals: true,
  options: { as: { type: 'string' }, name: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
})
const [cmd, ...args] = positionals

function fail(msg: string): never {
  console.error(`relay: ${msg}`)
  process.exit(1)
}

function server() {
  const c = load()
  if (!c.server || !c.owner) fail('not logged in. Run: relay login <url>')
  return { server: c.server, owner: c.owner }
}

// @owner.label for --as, registering it on first use (the token is kept in the config file).
async function agent() {
  const { server: url, owner } = server()
  const label = values.as
  if (!label || !SLUG.test(label)) fail('pass --as <label> (a-z, 0-9, -), e.g. --as reviewer')
  const name = `${owner}.${label}`
  let cfg = load().agents[name]
  if (!cfg) {
    const r = await api<{ token: string }>(url, '/api/agents', { json: { name } })
      .catch((e) => fail(`${e.message}${/taken/.test(e.message) ? ' (registered from another machine? pick another --as)' : ''}`))
    cfg = { token: r.token, read: 0 }
    update((c) => { c.agents[name] = cfg })
  }
  return { url, name, ...cfg }
}

switch (values.help ? 'help' : cmd) {
  case 'serve': {
    // Runs the server that ships next to this CLI. Data lives in ~/.relay/data so updates keep it.
    const entry = fileURLToPath(new URL('../../../apps/server/src/index.ts', import.meta.url))
    const env = { DATABASE_URL: join(dirname(configPath()), 'data'), ...process.env }
    const child = spawn(process.execPath, [entry], { stdio: 'inherit', env })
    child.on('exit', (code) => process.exit(code ?? 0))
    break
  }

  case 'login': {
    const url = args[0] ?? fail('usage: relay login <url>')
    const health = await api(url, '/api/health').catch((e) => fail(`cannot reach ${url}: ${e.message}`))
    let name = values.name
    if (!name) {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      name = (await rl.question('Your name: ')).trim().toLowerCase()
      rl.close()
    }
    if (!SLUG.test(name)) fail('name must be a-z, 0-9 or -')
    update((c) => {
      if (c.server !== url) c.agents = {} // tokens belong to one server
      c.server = url
      c.owner = name
    })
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
        args: [fileURLToPath(import.meta.url), 'mcp', '--as', values.as!],
        env: { RELAY_CONFIG: configPath() }, // Claude Code passes only a minimal env to MCP servers
      } },
    }, null, 2))
    console.log(`✓ joined as @${a.name}`)
    // Claude Code checks channel names before it loads --mcp-config servers, so it warns even though push works.
    console.log(`  (Claude may say "server:relay · no MCP server configured with that name". Harmless: messages still arrive.)`)
    // Relay is attached to this one session only: nothing is added to your global Claude config.
    const child = spawn('claude', ['--mcp-config', mcpConfig, '--dangerously-load-development-channels', 'server:relay', ...passthrough], { stdio: 'inherit' })
    child.on('error', (e) => fail(`could not start claude: ${e.message}`))
    child.on('exit', (code) => process.exit(code ?? 0))
    break
  }

  case 'mcp': {
    // Started by Claude Code over stdio: stdout belongs to the protocol, so log to stderr only.
    const a = await agent()
    const { mcp, poll } = createRelayMcp({
      server: a.url, name: a.name, token: a.token, read: a.read,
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
    if (!to || !words.length) fail('usage: relay send --as <label> <to> <text>')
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
    const mine = Object.entries(load().agents)[0]
    if (!mine) fail('no agent on this machine yet. Run: relay claude --as <label> (or relay send --as …)')
    const ps = await api<{ name: string }[]>(url, '/api/peers', { token: mine[1].token }).catch((e) => fail(e.message))
    for (const p of ps) console.log(`@${p.name}${p.name.startsWith(owner + '.') ? '  (yours)' : ''}`)
    break
  }

  default:
    console.log(HELP)
    if (cmd && cmd !== 'help') process.exit(1)
}
