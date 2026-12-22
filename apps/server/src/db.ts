import { mkdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'

// pg.Pool and PGlite share this shape, so the rest of the server doesn't care which one it got.
export type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>; close: () => Promise<void> }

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
  // v0.2: roles, self-reported status, delivery
  `alter table agents add column if not exists role text`,
  `alter table agents add column if not exists status text not null default 'idle'`,
  `alter table agents add column if not exists note text`,
  `alter table agents add column if not exists status_at timestamptz`,
  `alter table messages add column if not exists delivered_at timestamptz`,
  `create table if not exists statuses (
    id serial primary key,
    agent text not null references agents(name),
    status text not null,
    note text,
    at timestamptz not null default now()
  )`,
  // v1.0: passkey sign-in (RELAY_AUTH=passkey). Secrets are stored as sha256 hashes only.
  `create table if not exists users (
    name text primary key,
    admin boolean not null default false,
    created_at timestamptz not null default now()
  )`,
  `create table if not exists passkeys (
    id text primary key,
    user_name text not null references users(name) on delete cascade,
    public_key bytea not null,
    counter bigint not null default 0,
    transports text,
    created_at timestamptz not null default now()
  )`,
  `create table if not exists sessions (
    token_hash text primary key,
    user_name text not null references users(name) on delete cascade,
    expires_at timestamptz not null
  )`,
  `create table if not exists invites (
    token_hash text primary key,
    admin boolean not null default false,
    created_by text,
    expires_at timestamptz not null,
    used_by text
  )`,
  `create table if not exists challenges (
    id text primary key,
    challenge text not null,
    expires_at timestamptz not null
  )`,
  // relay login on a machine: a code the person approves in the browser, then a key for that machine
  `create table if not exists devices (
    code text primary key,
    secret_hash text not null unique,
    user_name text references users(name) on delete cascade,
    expires_at timestamptz not null
  )`,
  `alter table users add column if not exists github_id bigint unique`, // RELAY_AUTH=github
  `alter table agents add column if not exists revoked_at timestamptz`, // an admin cut it off; history stays
  `alter table agents add column if not exists human boolean not null default false`, // a person writing from the dashboard
  `create table if not exists machine_keys (
    key_hash text primary key,
    user_name text not null references users(name) on delete cascade,
    created_at timestamptz not null default now()
  )`,
  // v1.1: projects, and answers to pick from while an agent is stuck
  `alter table agents add column if not exists project text`,
  `alter table agents add column if not exists choices jsonb`,
]

function postgres(connectionString: string): Db {
  const pool = new pg.Pool({ connectionString })
  // Postgres restarting drops idle connections; the pool opens new ones. Unhandled, this event would end the server.
  pool.on('error', (e) => console.error(`relay: lost a database connection: ${e.message}`))
  return { query: (sql, params) => pool.query(sql, params), close: () => pool.end() }
}

// postgres://… → real Postgres (Hetzner, RDS). Anything else → embedded PGlite at that folder; undefined = in memory.
export async function openDb(target?: string): Promise<Db> {
  const remote = target?.startsWith('postgres')
  if (target && !remote) mkdirSync(target, { recursive: true }) // PGlite only creates the last folder itself
  const db: Db = remote ? postgres(target!) : new PGlite(target)
  for (const sql of schema) await db.query(sql)
  return db
}
