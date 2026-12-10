import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server'
import type { Hono } from 'hono'
import { INVITE_GONE, accounts, body } from './accounts.ts'
import { hash } from './auth.ts'
import type { Db } from './db.ts'

// RELAY_AUTH=passkey: people sign up with an invite link and sign in with a passkey (Face ID, Windows Hello, a key).

const USER = /^[a-z0-9-]{1,32}$/ // same rule as relay login --name

export function passkeyRoutes(app: Hono<any>, db: Db, origin: string) {
  const rpID = new URL(origin).hostname
  const a = accounts(db, origin)

  // Sign up: an invite, a name and a new passkey.
  app.post('/api/auth/register/options', async (c) => {
    const { invite, name } = await body(c)
    if (!(await a.openInvite(invite))) return c.json({ error: INVITE_GONE }, 410)
    if (typeof name !== 'string' || !USER.test(name)) return c.json({ error: 'name: 1-32 of a-z, 0-9 or "-"' }, 400)
    if ((await db.query('select 1 from users where name = $1', [name])).rows.length) return c.json({ error: `${name} is taken` }, 409)
    const options = await generateRegistrationOptions({
      rpName: 'Relay', rpID, userName: name, attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
    })
    return c.json({ challengeId: await a.saveChallenge(options.challenge), options })
  })

  app.post('/api/auth/register/verify', async (c) => {
    const { invite, name, challengeId, response } = await body(c)
    const challenge = await a.takeChallenge(challengeId)
    if (!challenge || typeof invite !== 'string' || typeof name !== 'string' || !USER.test(name)) return c.json({ error: 'sign-up timed out, try again' }, 400)
    const v = await verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false })
      .catch(() => null)
    if (!v?.verified) return c.json({ error: 'the passkey could not be verified' }, 400)
    // Use the invite up first, so one link can never make two accounts.
    const admin = await a.useInvite(invite, name)
    if (admin === null) return c.json({ error: INVITE_GONE }, 410)
    const made = await db.query('insert into users (name, admin) values ($1, $2) on conflict do nothing returning name', [name, admin])
    if (!made.rows.length) {
      await db.query('update invites set used_by = null where token_hash = $1', [hash(invite)])
      return c.json({ error: `${name} is taken` }, 409)
    }
    const { id, publicKey, counter, transports } = v.registrationInfo.credential
    await db.query('insert into passkeys (id, user_name, public_key, counter, transports) values ($1, $2, $3, $4, $5)',
      [id, name, Buffer.from(publicKey), counter, transports?.join(',') ?? null])
    await a.startSession(c, name)
    return c.json({ name, admin }, 201)
  })

  // Sign in: the browser offers the passkeys it has for this site; no name needed.
  app.post('/api/auth/login/options', async (c) => {
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred' })
    return c.json({ challengeId: await a.saveChallenge(options.challenge), options })
  })

  app.post('/api/auth/login/verify', async (c) => {
    const { challengeId, response } = await body(c)
    const challenge = await a.takeChallenge(challengeId)
    if (!challenge || typeof response?.id !== 'string') return c.json({ error: 'sign-in timed out, try again' }, 400)
    const { rows } = await db.query('select id, user_name, public_key, counter, transports from passkeys where id = $1', [response.id])
    const pk = rows[0]
    if (!pk) return c.json({ error: 'unknown passkey (made for another Relay, or its account is gone)' }, 401)
    const v = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false,
      credential: { id: pk.id, publicKey: new Uint8Array(pk.public_key), counter: Number(pk.counter), transports: pk.transports?.split(',') },
    }).catch(() => null)
    if (!v?.verified) return c.json({ error: 'the passkey could not be verified' }, 401)
    await db.query('update passkeys set counter = $2 where id = $1', [pk.id, v.authenticationInfo.newCounter])
    await a.startSession(c, pk.user_name)
    const user = await db.query('select name, admin from users where name = $1', [pk.user_name])
    return c.json(user.rows[0])
  })
}
