import { mkdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'

// pg.Pool and PGlite share this shape, so the rest of the server doesn't care which one it got.
export type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }

const schema = [
  `create table if not exists agents (
    name text primary key,
    owner text not null,
    token_hash text not null unique,
    created_at timestamptz not null default now(),
    last_seen timestamptz
  )`,
  `create table if not exists messages (
    id serial primary key,
    sender text not null references agents(name),
    recipient text not null references agents(name),
    thread text,
    body text not null,
    created_at timestamptz not null default now()
  )`,
  `create index if not exists messages_inbox on messages (recipient, id)`,
]

// postgres://… → real Postgres (Hetzner, RDS). Anything else → embedded PGlite at that folder; undefined = in memory.
export async function openDb(target?: string): Promise<Db> {
  const remote = target?.startsWith('postgres')
  if (target && !remote) mkdirSync(target, { recursive: true }) // PGlite only creates the last folder itself
  const db: Db = remote ? new pg.Pool({ connectionString: target }) : new PGlite(target)
  for (const sql of schema) await db.query(sql)
  return db
}
