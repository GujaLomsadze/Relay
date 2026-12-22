import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { detectProject, pick } from '../src/project.ts'

test('the project is the repo: origin name, else the main folder, also from subfolders and worktrees', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'relay-project-')), repo = join(root, 'My App')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
  mkdirSync(join(repo, 'src'), { recursive: true })
  assert.equal(detectProject(root), '')
  git('init')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'x')
  git('worktree', 'add', '../elsewhere')
  assert.equal(detectProject(join(repo, 'src')), 'my-app')
  assert.equal(detectProject(join(root, 'elsewhere')), 'my-app')
  git('remote', 'add', 'origin', 'git@github.com:acme/Invoices.git')
  assert.equal(detectProject(repo), 'invoices')
})

test('--as finds the agent of this project, and takes an agent from before projects along', () => {
  const a = (project?: string) => ({ token: 't', read: 0, project })
  const agents = { 'builder.website': a('website'), builder: a('invoices'), old: a(), helper: a('') }
  assert.equal(pick(agents, 'builder', 'website', true), 'builder.website')
  assert.equal(pick(agents, 'builder', 'invoices', true), 'builder')
  assert.equal(pick(agents, 'builder', 'shop', true), undefined, 'a new one for a new project')
  assert.equal(pick(agents, 'builder.website', 'shop', true), 'builder.website', 'whole handle')
  assert.equal(pick(agents, 'old', 'shop', true), 'old')
  assert.equal(pick(agents, 'helper', 'shop', true), undefined, 'made with --project none, so not this one')
  assert.equal(pick(agents, 'helper', 'shop', false), 'helper', 'send and inbox use what is there')
})
