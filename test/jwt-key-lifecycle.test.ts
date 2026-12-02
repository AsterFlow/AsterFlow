import { describe, expect, test } from 'bun:test'
import { JWKSet, JWT, JWTError, JWTKey, RemoteJWKSet, type JsonWebKey } from '../plugins/jwt/src/index'

const SECRET = 'key-lifecycle-secret-with-32-bytes-min!'
const at = (seconds: number) => () => new Date(seconds * 1000)

async function code(run: Promise<unknown>): Promise<string | undefined> {
  try {
    await run
    return undefined
  } catch (error) {
    expect(error).toBeInstanceOf(JWTError)
    return (error as JWTError).code
  }
}

async function makePair(kid?: string) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
  const jwk = { ...await crypto.subtle.exportKey('jwk', pair.publicKey), alg: 'ES256', ...(kid ? { kid } : {}) } as JsonWebKey
  return { ...pair, jwk }
}

describe('verify cache', () => {
  test('changing a verified payload does not reach later requests', async () => {
    let now = 1_000_000
    const jwt = new JWT({ secret: SECRET, verify: { cache: 10, currentDate: () => new Date(now * 1000) } })
    const token = await jwt.sign({ sub: 'a', role: 'user', teams: [{ id: 1 }] }, { expiresIn: 60, currentDate: at(now) })
    for (let hit = 0; hit < 3; hit++) {
      const { payload, header } = await jwt.verify(token)
      expect(payload).toEqual({ iat: now, sub: 'a', role: 'user', teams: [{ id: 1 }], exp: now + 60 })
      expect(header.alg).toBe('HS256')
      payload.role = 'admin'
      payload.exp = now + 1e6
      ;(payload.teams as { id: number }[])[0]!.id = 99
      header.alg = 'none' as never
    }
    now += 61
    expect(await code(jwt.verify(token))).toBe('TOKEN_EXPIRED')
  })

  test('isRevoked() cannot change the cached claims', async () => {
    const jwt = new JWT({ secret: SECRET, sign: { expiresIn: 60 }, verify: { cache: 10, isRevoked: (payload) => {
      const admin = payload.role === 'admin'
      payload.role = 'admin'
      return admin
    } } })
    const token = await jwt.sign({ role: 'user' })
    for (let hit = 0; hit < 3; hit++) expect(await code(jwt.verify(token))).toBeUndefined()
  })

  test('a __proto__ claim stays an ordinary key in the copies', async () => {
    const jwt = new JWT({ secret: SECRET, sign: { expiresIn: 60 }, verify: { cache: 10 } })
    const token = await jwt.sign(JSON.parse('{"__proto__":{"admin":true}}'))
    for (let hit = 0; hit < 2; hit++) {
      const { payload } = await jwt.verify(token)
      expect((payload as { admin?: boolean }).admin).toBeUndefined()
      expect(Object.hasOwn(payload, '__proto__')).toBe(true)
    }
  })

  test('a key withdrawn from the JWKS stops working as it does without the cache', async () => {
    const pair = await makePair('k1')
    const issuer = new JWT({ privateKey: pair.privateKey, algorithm: 'ES256', sign: { kid: 'k1', expiresIn: '30d' } })
    const token = await issuer.sign({ sub: 'a' })
    for (const cache of [0, 10]) {
      let now = 0
      let keys: unknown[] = [pair.jwk]
      const jwks = new RemoteJWKSet('https://idp.test/jwks', { now: () => now, fetch: (async () => Response.json({ keys })) as unknown as typeof fetch })
      const jwt = new JWT({ jwks, verify: { cache } })
      for (let hit = 0; hit < 3; hit++) expect(await code(jwt.verify(token))).toBeUndefined()
      keys = []
      now = 9 * 60_000
      expect(await code(jwt.verify(token))).toBeUndefined()
      now = 11 * 60_000
      expect(await code(jwt.verify(token))).toBe('KEY_NOT_FOUND')
    }
  })

  test('a fresh JWKS serves cached tokens without resolving the key again', async () => {
    const pair = await makePair('k1')
    const issuer = new JWT({ privateKey: pair.privateKey, algorithm: 'ES256', sign: { kid: 'k1', expiresIn: 60 } })
    const token = await issuer.sign({})
    let lookups = 0
    class CountingSet extends RemoteJWKSet {
      override getKeys(header: Parameters<RemoteJWKSet['getKeys']>[0]) {
        lookups++
        return super.getKeys(header)
      }
    }
    const jwks = new CountingSet('https://idp.test/jwks', { fetch: (async () => Response.json({ keys: [pair.jwk] })) as unknown as typeof fetch })
    const jwt = new JWT({ jwks, verify: { cache: 10 } })
    for (let hit = 0; hit < 10; hit++) await jwt.verify(token)
    expect(lookups).toBeLessThanOrEqual(2)

    jwt.clearCache()
    await jwt.verify(token)
    expect(lookups).toBe(3)
    await jwt.verify(token)
    expect(lookups).toBe(3)
  })

  test('a custom JWKSet without a revision is never cached', async () => {
    const pair = await makePair()
    const key = await JWTKey.fromCryptoKey(pair.publicKey, 'ES256')
    let keys = [key]
    class Custom extends JWKSet {
      getKeys() {
        return Promise.resolve(keys)
      }
    }
    const jwt = new JWT({ jwks: new Custom(), verify: { cache: 10 } })
    const token = await new JWT({ privateKey: pair.privateKey, algorithm: 'ES256', sign: { expiresIn: 60 } }).sign({})
    expect(await code(jwt.verify(token))).toBeUndefined()
    keys = []
    expect(await code(jwt.verify(token))).toBe('SIGNATURE_INVALID')
  })
})

describe('sign() and verify() agree', () => {
  test('a token without a required claim is never issued', async () => {
    const jwt = new JWT({ secret: SECRET })
    const failure = await jwt.sign({ sub: 'u1' }).catch((error: unknown) => error as JWTError)
    expect(failure).toMatchObject({ code: 'PAYLOAD_INVALID' })
    expect((failure as JWTError).message).toContain('expiresIn')
    expect(await code(jwt.verify(await jwt.sign({ sub: 'u1' }, { expiresIn: 60 })))).toBeUndefined()

    const strict = new JWT({ secret: SECRET, sign: { expiresIn: 60 }, verify: { requiredClaims: ['exp', 'sub'] } })
    expect((await strict.sign({}).catch((error: unknown) => error as JWTError) as JWTError).message).toContain('"sub"')

    const eternal = new JWT({ secret: SECRET, verify: { requiredClaims: [] } })
    expect((await eternal.verify(await eternal.sign({ sub: 'u1' }))).payload.sub).toBe('u1')
  })
})

describe('key rotation', () => {
  test('sign.kid names only the key that signs: the old public key keeps verifying', async () => {
    for (const oldKid of [undefined, 'k1']) {
      const before = await makePair(oldKid)
      const after = await makePair()
      const old = new JWT({ privateKey: before.privateKey, algorithm: 'ES256', sign: { kid: 'k1', expiresIn: 60 } })
      const rotated = new JWT({ privateKey: after.privateKey, publicKey: oldKid ? before.jwk : before.publicKey, algorithm: 'ES256', sign: { kid: 'k2', expiresIn: 60 } })
      expect(await code(rotated.verify(await old.sign({})))).toBeUndefined()
      const token = await rotated.sign({})
      expect(JWT.decode(token).header.kid).toBe('k2')
      expect(await code(rotated.verify(token))).toBeUndefined()
      expect(await code(old.verify(token))).toBe('KEY_NOT_FOUND')
    }
  })

  test('a secret kept next to a signing private key does not take its kid', async () => {
    const pair = await makePair()
    const jwt = new JWT({ secret: SECRET, privateKey: pair.privateKey, algorithm: 'ES256', sign: { kid: 'k2', expiresIn: 60 } })
    const legacy = new JWT({ secret: SECRET, sign: { kid: 'old', expiresIn: 60 } })
    expect(await code(jwt.verify(await legacy.sign({})))).toBeUndefined()
    expect(JWT.decode(await jwt.sign({})).header).toMatchObject({ alg: 'ES256', kid: 'k2' })
    expect(await code(jwt.verify(await jwt.sign({})))).toBeUndefined()
  })

  test('rotation with `keys`: the first one signs, all verify by kid', async () => {
    const [current, previous] = [await JWTKey.fromSecret(SECRET, 'HS256', { kid: '2' }), await JWTKey.fromSecret(`${SECRET}-old`, 'HS256', { kid: '1' })]
    const jwt = new JWT({ keys: [current, previous], sign: { expiresIn: 60 } })
    const old = new JWT({ keys: [previous], sign: { expiresIn: 60 } })
    expect(await code(jwt.verify(await old.sign({})))).toBeUndefined()
    expect(JWT.decode(await jwt.sign({})).header.kid).toBe('2')
  })
})
