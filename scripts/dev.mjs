// Runs the server and the dashboard together; Ctrl-C (or either one dying) stops both.
import { spawn } from 'node:child_process'

// detached = own process group, so we can stop npm *and* everything it started.
const procs = ['@relay/server', '@relay/web'].map((w) =>
  spawn('npm', ['run', 'dev', '-w', w], { stdio: 'inherit', detached: true }))
const stop = (code = 0) => {
  for (const p of procs) try { process.kill(-p.pid, 'SIGTERM') } catch {}
  process.exit(code)
}
for (const p of procs) p.on('exit', (code) => stop(code ?? 1))
process.on('SIGINT', () => stop())
process.on('SIGTERM', () => stop())
