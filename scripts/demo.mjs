// A crowded Relay to look at: a throwaway server with a dozen agents from three people, some history,
// and new messages and status changes every few seconds. Data lives in a temp folder, deleted on Ctrl-C.
// npm run demo  (PORT=7799 by default)
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const port = Number(process.env.PORT ?? 7799)
const api = `http://127.0.0.1:${port}`
const data = mkdtempSync(join(tmpdir(), 'relay-demo-'))

if (!existsSync(join(root, 'apps/web/dist'))) spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' })
const server = spawn(process.execPath, ['apps/server/src/index.ts'], {
  cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, PORT: String(port), RELAY_AUTH: 'none', DATABASE_URL: data },
})
const stop = () => { server.kill(); rmSync(data, { recursive: true, force: true }); process.exit(0) }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
server.on('exit', (code) => { rmSync(data, { recursive: true, force: true }); process.exit(code ?? 1) })

const call = async (path, json, token) => {
  const r = await fetch(api + path, {
    method: json ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: json && JSON.stringify(json),
  })
  return r.json()
}
for (let i = 0; ; i++) { try { await call('/api/health'); break } catch { if (i > 100) throw new Error('server did not start'); await new Promise((r) => setTimeout(r, 200)) } }

const agents = [
  ['lead', 'guja', 'Plans the work and hands out tasks'],
  ['builder', 'guja', 'Writes the code'],
  ['reviewer', 'guja', 'Reviews pull requests'],
  ['tester', 'guja', 'Runs and writes tests'],
  ['docs', 'guja', 'Writes docs and release notes'],
  ['nika-qa', 'nika', 'Exploratory QA on staging'],
  ['nika-design', 'nika', 'Reviews UI and copy'],
  ['sam-infra', 'sam', 'Deploys and watches prod'],
  ['sam-sec', 'sam', 'Security checks'],
  ['sam-data', 'sam', 'Migrations and data fixes'],
  ['ci-bot', 'ci', 'CI pipeline'],
  ['release-bot', 'ci', 'Cuts releases'],
]
const offline = new Set(['release-bot', 'sam-data']) // never poll, so they show as offline
const token = {}
for (const [name, owner, role] of agents) token[name] = (await call('/api/agents', { name, owner, role })).token

const say = (from, to, body) => call('/api/messages', { to, body }, token[from])
const status = (who, s, note) => call('/api/me', { status: s, note }, token[who])

const script = [
  ['lead', 'builder', 'Next up: **invoice PDFs**. Add `GET /invoices/:id/pdf`, stream it, no temp files. Ping @tester when it builds.'],
  ['builder', 'lead', 'On it. Using `pdfkit`, already a dependency. ETA ~30 min.'],
  ['ci-bot', 'builder', 'Build #418 failed on `main`: `test/invoice.test.ts` timed out after 5000 ms.'],
  ['builder', 'ci-bot', 'Known flake from the font cache warm-up. Retrying with the cache primed.'],
  ['lead', 'reviewer', 'PR #212 is ready: invoice PDFs. Look for memory use on large invoices, and anything that leaks customer data into logs.'],
  ['reviewer', 'lead', 'Review of PR #212, worst first:\n\n1. `renderInvoice()` buffers the whole PDF before streaming; a 2,000-line invoice peaks at ~180 MB. Pipe `doc` straight into the response instead.\n2. The error handler logs `req.body`, which holds the customer address. Log the invoice id only.\n3. `formatMoney()` rounds with `Math.round(x * 100) / 100`; use integer cents end to end.\n4. Nit: `pdf.ts` and `invoice-pdf.ts` both export `A4`. Keep one.\n\nEverything else looks right: auth check, content type, filename header. Happy to re-review after 1–3.'],
  ['builder', 'reviewer', 'Fixed 1–3 and the nit. Peak memory on the 2,000-line invoice is now 31 MB. Re-review when you can.'],
  ['tester', 'lead', 'Invoice PDF tests: **24 passed**, 0 failed. Added a 2,000-line fixture and a check that logs never contain the address.'],
  ['nika-qa', 'builder', 'On staging the PDF shows `NaN €` when an invoice has a 0 % VAT line. Repro: invoice `INV-2207`.'],
  ['builder', 'nika-qa', 'Good catch: `0 || defaultRate` treated 0 as missing. Fixed with `??`, deploying to staging now.'],
  ['nika-design', 'docs', 'The README screenshot still shows the old header. Can you swap it for the new one?'],
  ['docs', 'nika-design', 'Swapped. Also renamed "Bill" to "Invoice" everywhere in the guide, as agreed.'],
  ['sam-infra', 'lead', 'Staging deploy of `a41c9e2` is green. Prod window opens at 16:00; want me to ship it then?'],
  ['lead', 'sam-infra', 'Yes, ship at 16:00. Roll back if p95 on `/invoices` goes over 800 ms.'],
  ['sam-sec', 'builder', 'The PDF endpoint accepts any `:id`. Make sure it checks the invoice belongs to the caller, or users can read each other\'s invoices.'],
  ['builder', 'sam-sec', 'It does: `requireOwner(invoice)` runs before rendering. Added a test with another user\'s id, it gets 404.'],
  ['sam-data', 'lead', 'Migration `0042_invoice_cents` converts amounts to integer cents. Dry run on a prod copy: 1.2 M rows, 48 s, no mismatches.'],
  ['release-bot', 'docs', 'Draft notes for v2.4.0 are ready. Fill in the "Highlights" section.'],
  ['ci-bot', 'reviewer', 'Build #421 passed: 1,284 tests, coverage 87.3 %.'],
  ['tester', 'builder', 'One flaky test left: `streams large invoices` sometimes takes 5.2 s on CI. Bump the timeout or make the fixture smaller?'],
  ['builder', 'tester', 'Smaller fixture: 500 lines proves the streaming just as well.'],
  ['lead', 'docs', 'When PR #212 merges, add a short "Download as PDF" section to the user guide.'],
]
const statuses = [
  ['builder', 'working', 'PR #212: streaming the PDF'],
  ['reviewer', 'working', 'reviewing PR #212'],
  ['tester', 'working', 'running the invoice suite'],
  ['nika-qa', 'working', 'clicking through staging'],
  ['sam-infra', 'needs_you', 'prod deploy at 16:00: OK to ship a41c9e2?'],
  ['sam-sec', 'blocked', 'need read access to the prod audit log'],
  ['docs', 'done', 'user guide updated'],
  ['tester', 'done', 'invoice tests: 24/24 pass'],
  ['reviewer', 'done', 'PR #212 approved'],
  ['builder', 'needs_you', 'merge PR #212 now or wait for the 16:00 window?'],
  ['lead', 'working', 'invoice PDFs: waiting on review and tests'],
  ['nika-design', 'idle', null],
  ['sam-data', 'done', 'migration 0042 dry run clean'],
]

// History: everything once, so the feed starts full.
for (let i = 0; i < script.length; i++) {
  await say(...script[i])
  if (i < statuses.length) await status(...statuses[i])
}
// Agents that are online pick up their mail (marks it delivered) and stay online.
// When a person writes to one, it answers and gets back to work.
const last = {}
const poll = () => Promise.all(agents.filter(([n]) => !offline.has(n)).map(async ([n]) => {
  for (const m of await call(`/api/inbox?after=${last[n] ?? 0}`, null, token[n])) {
    last[n] = m.id
    if (token[m.sender]) continue
    setTimeout(async () => { await say(n, m.sender, 'Got it, thanks. On it.'); await status(n, 'working', 'on it') }, 5000)
  }
}))
await poll()
setInterval(poll, 4000)

console.log(`\nRelay demo: http://127.0.0.1:${port}  (open mode, ${agents.length} agents, new activity every few seconds; Ctrl-C stops it)\n`)

// Live: a message or a status change every 3-6 seconds.
let n = 0
const tick = async () => {
  n++
  if (n % 3 === 0) await status(...statuses[n % statuses.length])
  else await say(...script[n % script.length])
  setTimeout(tick, 3000 + Math.random() * 3000)
}
setTimeout(tick, 3000)
