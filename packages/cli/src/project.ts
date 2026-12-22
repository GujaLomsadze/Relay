import { execFileSync } from 'node:child_process'
import { basename, dirname } from 'node:path'
import type { Config } from './config.ts'

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32).replace(/^-+|-+$/g, '')

// The project is the git repo you are in: its origin's name, so everyone's clone counts as the same project,
// else its folder (the main one, also from a worktree). Outside a repo there is none.
export function detectProject(cwd = process.cwd()): string {
  const git = (...args: string[]) => {
    try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return '' }
  }
  const origin = git('remote', 'get-url', 'origin').replace(/\/+$/, '').replace(/\.git$/, '')
  if (origin) return slug(origin.split(/[/:\\]/).at(-1)!)
  const dir = git('rev-parse', '--path-format=absolute', '--git-common-dir')
  return dir && slug(basename(basename(dir) === '.git' ? dirname(dir) : dir).replace(/\.git$/, ''))
}

// Which of this machine's agents "--as name" means in this project; undefined = none yet, register it.
// An agent from before projects (project undefined) is taken along into the first project it is started in.
export function pick(agents: Config['agents'], name: string, project: string, joining: boolean): string | undefined {
  if (project && agents[`${name}.${project}`]) return `${name}.${project}`
  const a = agents[name]
  if (!a) return
  const full = !!a.project && name.endsWith(`.${a.project}`) // the whole handle was typed
  if (!joining || !project || full || a.project === undefined || a.project === project) return name
}
