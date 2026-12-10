import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'

// A software passkey for tests: what Face ID / Windows Hello would do in the browser.
export const b64u = (b: Uint8Array | string) => Buffer.from(b).toString('base64url')
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest()

// Just enough CBOR for a "none" attestation: unsigned/negative ints, bytes, text, maps.
function cbor(v: unknown): Buffer {
  const head = (major: number, n: number) => n < 24 ? Buffer.from([major << 5 | n])
    : n < 256 ? Buffer.from([major << 5 | 24, n]) : Buffer.from([major << 5 | 25, n >> 8, n & 255])
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v)
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)])
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), v])
  const entries = v instanceof Map ? [...v] : Object.entries(v as object)
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, x]) => [cbor(k), cbor(x)])])
}

export function softKey(ORIGIN: string) {
  const RP = new URL(ORIGIN).hostname
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const id = randomBytes(16)
  const jwk = publicKey.export({ format: 'jwk' })
  const cose = new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]])
  let counter = 0
  const authData = (flags: number, extra = Buffer.alloc(0)) =>
    Buffer.concat([sha(RP), Buffer.from([flags]), Buffer.from([0, 0, 0, ++counter]), extra])
  const clientData = (type: string, challenge: string) => Buffer.from(JSON.stringify({ type, challenge, origin: ORIGIN, crossOrigin: false }))
  return {
    create: (challenge: string) => ({
      id: b64u(id), rawId: b64u(id), type: 'public-key', clientExtensionResults: {},
      response: {
        clientDataJSON: b64u(clientData('webauthn.create', challenge)),
        attestationObject: b64u(cbor({ fmt: 'none', attStmt: {}, authData: authData(0x45, Buffer.concat([Buffer.alloc(16), Buffer.from([0, id.length]), id, cbor(cose)])) })),
        transports: ['internal'],
      },
    }),
    get: (challenge: string) => {
      const ad = authData(0x05)
      const cd = clientData('webauthn.get', challenge)
      return {
        id: b64u(id), rawId: b64u(id), type: 'public-key', clientExtensionResults: {},
        response: { clientDataJSON: b64u(cd), authenticatorData: b64u(ad), signature: b64u(sign('sha256', Buffer.concat([ad, sha(cd)]), privateKey as KeyObject)) },
      }
    },
  }
}
