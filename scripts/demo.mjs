// A crowded Relay to look at: a throwaway server with a dozen agents from three people in two projects, some history,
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

// [short name in the script below, owner, role, project, name]: both projects have a builder, infra and docs help in all.
const agents = [
  ['lead', 'guja', 'Plans the work', 'invoices'],
  ['builder', 'guja', 'Writes the code', 'invoices'],
  ['reviewer', 'guja', 'Reviews pull requests', 'invoices'],
  ['tester', 'guja', 'Runs the tests', 'invoices'],
  ['docs', 'guja', 'Writes the docs'],
  ['qa', 'nika', 'Tests on staging', 'invoices'],
  ['design', 'nika', 'Reviews UI and copy', 'website'],
  ['web-builder', 'nika', 'Builds the site', 'website', 'builder'],
  ['infra', 'sam', 'Deploys and watches prod'],
  ['security', 'sam', 'Security checks', 'invoices'],
  ['data', 'sam', 'Migrations', 'invoices'],
]
const offline = new Set(['data']) // never polls, so it shows as offline
const token = {}, handle = {}
for (const [id, owner, role, project, name] of agents) ({ token: token[id], name: handle[id] } = await call('/api/agents', { name: name ?? id, owner, role, project }))
const ours = new Set(Object.values(handle))

const say = (from, to, body) => call('/api/messages', { to: handle[to] ?? to, body }, token[from])
const status = (who, s, note, choices) => call('/api/me', { status: s, note, choices }, token[who])

const script = [
  ['lead', 'builder', 'Next up: **invoice PDFs**. Add `GET /invoices/:id/pdf`, stream it, no temp files. Ping @tester when it builds.'],
  ['builder', 'lead', 'On it. Using `pdfkit`, already a dependency. ETA ~30 min.'],
  ['infra', 'builder', 'Build #418 failed on `main`: `test/invoice.test.ts` timed out after 5000 ms.'],
  ['builder', 'infra', 'Known flake from the font cache warm-up. Retrying with the cache primed.'],
  ['lead', 'reviewer', 'PR #212 is ready: invoice PDFs. Look for memory use on large invoices, and anything that leaks customer data into logs.'],
  ['reviewer', 'lead', 'Review of PR #212, worst first:\n\n1. `renderInvoice()` buffers the whole PDF before streaming; a 2,000-line invoice peaks at ~180 MB. Pipe `doc` straight into the response instead.\n2. The error handler logs `req.body`, which holds the customer address. Log the invoice id only.\n3. `formatMoney()` rounds with `Math.round(x * 100) / 100`; use integer cents end to end.\n4. Nit: `pdf.ts` and `invoice-pdf.ts` both export `A4`. Keep one.\n\nEverything else looks right: auth check, content type, filename header. Happy to re-review after 1–3.'],
  ['builder', 'reviewer', 'Fixed 1–3 and the nit. Peak memory on the 2,000-line invoice is now 31 MB. Re-review when you can.'],
  ['tester', 'lead', 'Invoice PDF tests: **24 passed**, 0 failed. Added a 2,000-line fixture and a check that logs never contain the address.'],
  ['qa', 'builder', 'On staging the PDF shows `NaN €` when an invoice has a 0 % VAT line. Repro: invoice `INV-2207`.'],
  ['builder', 'qa', 'Good catch: `0 || defaultRate` treated 0 as missing. Fixed with `??`, deploying to staging now.'],
  ['design', 'docs', 'The README screenshot still shows the old header. Can you swap it for the new one?'],
  ['docs', 'design', 'Swapped. Also renamed "Bill" to "Invoice" everywhere in the guide, as agreed.'],
  ['infra', 'lead', 'Staging deploy of `a41c9e2` is green. Prod window opens at 16:00; want me to ship it then?'],
  ['lead', 'infra', 'Yes, ship at 16:00. Roll back if p95 on `/invoices` goes over 800 ms.'],
  ['security', 'builder', 'The PDF endpoint accepts any `:id`. Make sure it checks the invoice belongs to the caller, or users can read each other\'s invoices.'],
  ['builder', 'security', 'It does: `requireOwner(invoice)` runs before rendering. Added a test with another user\'s id, it gets 404.'],
  ['data', 'lead', 'Migration `0042_invoice_cents` converts amounts to integer cents. Dry run on a prod copy: 1.2 M rows, 48 s, no mismatches.'],
  ['design', 'web-builder', 'The pricing page needs more room above the plans on phones: 32 px instead of 16.'],
  ['web-builder', 'design', 'Done, live on the preview. The plan names no longer wrap either.'],
  ['web-builder', 'infra', 'Can you point `preview.example.com` at the new site build?'],
  ['tester', 'reviewer', 'Build #421 passed: 1,284 tests, coverage 87.3 %.'],
  ['tester', 'builder', 'One flaky test left: `streams large invoices` sometimes takes 5.2 s on CI. Bump the timeout or make the fixture smaller?'],
  ['builder', 'tester', 'Smaller fixture: 500 lines proves the streaming just as well.'],
  ['lead', 'docs', 'When PR #212 merges, add a short "Download as PDF" section to the user guide.'],
]
const statuses = [
  ['builder', 'working', 'PR #212: streaming the PDF'],
  ['reviewer', 'working', 'reviewing PR #212'],
  ['tester', 'working', 'running the invoice suite'],
  ['qa', 'working', 'clicking through staging'],
  ['infra', 'needs_you', 'prod deploy at 16:00: OK to ship a41c9e2?', ['Ship it', 'Hold off']],
  ['security', 'blocked', 'need read access to the prod audit log'],
  ['docs', 'done', 'user guide updated'],
  ['tester', 'done', 'invoice tests: 24/24 pass'],
  ['reviewer', 'done', 'PR #212 approved'],
  ['builder', 'needs_you', 'merge PR #212 now or wait for the 16:00 window?', ['Merge now', 'Wait for 16:00']],
  ['lead', 'working', 'invoice PDFs: waiting on review and tests'],
  ['design', 'working', 'pricing page on phones'],
  ['data', 'done', 'migration 0042 dry run clean'],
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
    if (ours.has(m.sender)) continue
    setTimeout(async () => { await say(n, m.sender, "Got it. I'll tell you when it's done."); await status(n, 'working', 'on your answer') }, 5000)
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
