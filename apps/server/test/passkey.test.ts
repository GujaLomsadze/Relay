import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { createApp } from '../src/app.ts'
import { createInvite } from '../src/auth.ts'
import { openDb } from '../src/db.ts'
import { b64u, softKey as makeKey } from './softkey.ts'

const ORIGIN = 'https://relay.example.com'
const softKey = () => makeKey(ORIGIN)

async function setup() {
  const db = await openDb()
  const { app } = createApp(db, 'passkey', ORIGIN)
  const call = async (path: string, init: { json?: unknown; cookie?: string; token?: string } = {}) => {
    const res = await app.request(path, {
      method: init.json === undefined ? 'GET' : 'POST',
      headers: {
        'content-type': 'application/json',
        ...(init.cookie && { cookie: init.cookie }),
        ...(init.token && { authorization: `Bearer ${init.token}` }),
      },
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
    })
    return { status: res.status, data: await res.json() as any, cookie: res.headers.get('set-cookie')?.split(';')[0] }
  }
  // Open an invite link and make a passkey, like the /invite page does.
  const signUp = async (inviteUrl: string, name: string, key = softKey()) => {
    const invite = inviteUrl.split('/invite/')[1]
    const o = await call('/api/auth/register/options', { json: { invite, name } })
    if (o.status !== 200) return o
    return call('/api/auth/register/verify', { json: { invite, name, challengeId: o.data.challengeId, response: key.create(o.data.options.challenge) } })
  }
  const signIn = async (key: ReturnType<typeof softKey>) => {
    const o = await call('/api/auth/login/options', { json: {} })
    return call('/api/auth/login/verify', { json: { challengeId: o.data.challengeId, response: key.get(o.data.options.challenge) } })
  }
  return { db, call, signUp, signIn }
}

test('first admin signs up with the setup link, signs in again with the passkey', async () => {
  const { db, call, signUp, signIn } = await setup()
  assert.equal((await call('/api/agents')).status, 401, 'dashboard data needs sign-in')
  assert.equal((await call('/api/feed')).status, 401)

  const key = softKey()
  const up = await signUp(await createInvite(db, ORIGIN, { admin: true }), 'guja', key)
  assert.equal(up.status, 201)
  assert.deepEqual(up.data, { name: 'guja', admin: true })
  assert.match(up.cookie!, /^relay_session=/)
  assert.deepEqual((await call('/api/auth/me', { cookie: up.cookie })).data, { name: 'guja', admin: true })
  assert.equal((await call('/api/agents', { cookie: up.cookie })).status, 200)

  const o = await call('/api/auth/login/options', { json: {} })
  const forged = key.get(o.data.options.challenge)
  forged.response.signature = b64u(randomBytes(72))
  assert.equal((await call('/api/auth/login/verify', { json: { challengeId: o.data.challengeId, response: forged } })).status, 401, 'bad signature')

  const again = await signIn(key)
  assert.equal(again.status, 200)
  assert.equal((await call('/api/auth/me', { cookie: again.cookie })).status, 200)

  await call('/api/auth/logout', { json: {}, cookie: again.cookie })
  assert.equal((await call('/api/auth/me', { cookie: again.cookie })).status, 401, 'logout ends the session')
})

test('a stranger cannot sign in or sign up', async () => {
  const { db, call, signUp, signIn } = await setup()
  assert.equal((await signIn(softKey())).status, 401, 'unknown passkey')
  assert.equal((await signUp(`${ORIGIN}/invite/made-up`, 'eve')).status, 410)
  const used = await createInvite(db, ORIGIN)
  assert.equal((await signUp(used, 'nika')).status, 201)
  assert.equal((await signUp(used, 'eve')).status, 410, 'an invite works once')
  await db.query(`update invites set expires_at = now() - interval '1 minute'`)
  assert.equal((await signUp(await createInvite(db, ORIGIN), 'late')).status, 201, 'fresh invite still fine')
  const expired = await createInvite(db, ORIGIN)
  await db.query(`update invites set expires_at = now() - interval '1 minute' where used_by is null`)
  assert.equal((await signUp(expired, 'late2')).status, 410, 'expired invite')
})

test('admins invite people; others cannot', async () => {
  const { db, call, signUp } = await setup()
  const admin = (await signUp(await createInvite(db, ORIGIN, { admin: true }), 'guja')).cookie
  const made = await call('/api/invites', { json: { days: 7 }, cookie: admin })
  assert.equal(made.status, 201)
  assert.match(made.data.url, /^https:\/\/relay\.example\.com\/invite\//)
  const nika = await signUp(made.data.url, 'nika')
  assert.deepEqual(nika.data, { name: 'nika', admin: false })
  assert.equal((await call('/api/invites', { json: { days: 1 }, cookie: nika.cookie })).status, 403)
  assert.equal((await signUp(await createInvite(db, ORIGIN), 'guja')).status, 409, 'names are unique')
})

test('relay login: a machine gets a key once its code is approved, and only then can add agents', async () => {
  const { db, call, signUp } = await setup()
  const cookie = (await signUp(await createInvite(db, ORIGIN, { admin: true }), 'guja')).cookie
  assert.equal((await call('/api/agents', { json: { name: 'reviewer' } })).status, 401, 'no key, no agent')

  const dev = await call('/api/device', { json: {} })
  assert.equal(dev.status, 201)
  assert.match(dev.data.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/)
  assert.equal(dev.data.url, `${ORIGIN}/device?code=${dev.data.code}`)
  assert.deepEqual((await call('/api/device/token', { json: { secret: dev.data.secret } })).data, { pending: true })
  assert.equal((await call('/api/device/approve', { json: { code: dev.data.code } })).status, 401, 'approving needs sign-in')
  assert.equal((await call('/api/device/approve', { json: { code: dev.data.code.toLowerCase() }, cookie })).status, 200)

  const got = await call('/api/device/token', { json: { secret: dev.data.secret } })
  assert.equal(got.data.user, 'guja')
  assert.equal((await call('/api/device/token', { json: { secret: dev.data.secret } })).status, 410, 'the key is handed out once')

  const agent = await call('/api/agents', { json: { name: 'reviewer', owner: 'someone-else' }, token: got.data.key })
  assert.equal(agent.status, 201)
  const list = (await call('/api/agents', { cookie })).data
  assert.equal(list[0].owner, 'guja', 'the owner is the signed-in person, not what the machine claims')
})
