import { describe, expect, test } from 'bun:test'
import { JWT, JWTError, JWTKey } from '../plugins/jwt/src/index'
import { Base64Url } from '../plugins/jwt/src/controllers/Base64Url'
import { JWTGuard } from '../plugins/jwt/src/controllers/JWTGuard'
import { AuthGuard } from '../plugins/auth/src/controllers/AuthGuard'
import { VerifyCache } from '../plugins/jwt/src/controllers/VerifyCache'

const SECRET = 'fast-path-secret-with-at-least-32-bytes!'
const bytes = (text: string) => new TextEncoder().encode(text)

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise
    return undefined
  } catch (error) {
    return (error as JWTError).code
  }
}

describe('JWTKey sync HMAC', () => {
  test('fromSecret signs and verifies synchronously, matching WebCrypto', async () => {
    const long = SECRET.repeat(2)
    const key = await JWTKey.fromSecret(long, 'HS384')
    const data = bytes('a.b')
    const signature = await key.sign(data)
    const raw = await crypto.subtle.importKey('raw', bytes(long), { name: 'HMAC', hash: 'SHA-384' }, false, ['verify'])
    expect(await crypto.subtle.verify('HMAC', raw, signature, data)).toBe(true)
    expect(key.verifySync('a.b', signature)).toBe(true)
    expect(key.verifySync(data, signature)).toBe(true)
    expect(key.verifySync('a.c', signature)).toBe(false)
    expect(key.verifySync('a.b', signature.subarray(1))).toBe(false)
    expect(key.toPublic().verifySync('a.b', signature)).toBe(true)
  })

  test('fromJWK oct keeps the raw secret; opaque CryptoKey and asymmetric keys have no sync path', async () => {
    const k = Buffer.from(SECRET).toString('base64url')
    const jwkKey = await JWTKey.fromJWK({ kty: 'oct', k }, 'HS256')
    const secretKey = await JWTKey.fromSecret(SECRET)
    expect(jwkKey.verifySync('x', await secretKey.sign(bytes('x')))).toBe(true)

    const opaque = await crypto.subtle.importKey('raw', bytes(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
    const fromCrypto = await JWTKey.fromCryptoKey(opaque, 'HS256')
    expect(fromCrypto.verifySync('x', new Uint8Array(32))).toBeUndefined()
    // The async path still works for such a key inside JWT.verify.
    const jwt = new JWT({ keys: [fromCrypto] })
    const token = await jwt.sign({ sub: 'a' }, { expiresIn: 60 })
    expect((await jwt.verify(token)).payload.sub).toBe('a')
    expect(await code(jwt.verify(`${token.slice(0, -2)}AA`))).toBe('SIGNATURE_INVALID')
  })

  test.each(['HS256', 'HS384', 'HS512'] as const)('%s: sync and WebCrypto paths agree for byte secrets', async (alg) => {
    // A view with an offset: only its own bytes are the secret.
    const padded = crypto.getRandomValues(new Uint8Array(96))
    const secret = padded.subarray(16, 80)
    const key = await JWTKey.fromSecret(secret, alg)
    const data = bytes('header.payload')
    const signature = await key.sign(data)
    expect(await key.verify(data, signature)).toBe(true)
    expect(key.verifySync(data, signature)).toBe(true)

    const tampered = signature.slice()
    tampered[0]! ^= 1
    expect(key.verifySync(data, tampered)).toBe(false)
    expect(key.verifySync(data, new Uint8Array())).toBe(false)
    const other = await JWTKey.fromSecret(padded.slice(0, 64), alg)
    expect(other.verifySync(data, signature)).toBe(false)
  })

  test('the imported secret is a copy: mutating the caller buffer does not change the key', async () => {
    const secret = bytes(SECRET)
    const key = await JWTKey.fromSecret(secret)
    const signature = await key.sign(bytes('x'))
    secret.fill(0)
    expect(key.verifySync('x', signature)).toBe(true)
    expect(await key.verify(bytes('x'), signature)).toBe(true)
  })

  test('wiping the secret while the import is pending does not leave a known key', async () => {
    const secret = bytes(SECRET)
    const pendingSecret = JWTKey.fromSecret(secret)
    secret.fill(0)
    const jwk = { kty: 'oct', k: Buffer.from(SECRET).toString('base64url') }
    const pendingJwk = JWTKey.fromJWK(jwk, 'HS256')
    jwk.k = Buffer.alloc(32).toString('base64url')

    const data = bytes('x')
    const expected = await (await JWTKey.fromSecret(SECRET)).sign(data)
    const forged = await (await JWTKey.fromSecret(new Uint8Array(32))).sign(data)
    for (const key of [await pendingSecret, await pendingJwk]) {
      expect(key.verifySync(data, expected)).toBe(true)
      expect(await key.verify(data, expected)).toBe(true)
      expect(key.verifySync(data, forged)).toBe(false)
    }
  })

  test('short oct JWKs and secrets are still rejected', async () => {
    const k = Buffer.alloc(31, 1).toString('base64url')
    expect(await code(JWTKey.fromJWK({ kty: 'oct', k }, 'HS256'))).toBe('KEY_TOO_SHORT')
    expect(await code(JWTKey.fromSecret(new Uint8Array(31)))).toBe('KEY_TOO_SHORT')
    expect(await code(JWTKey.fromJWK({ kty: 'oct' }, 'HS256'))).toBe('KEY_INVALID')
  })

  test('Base64Url.decode returns a correct view', () => {
    const decoded = Base64Url.decode(Base64Url.encode('hello'))
    expect(new TextDecoder().decode(decoded)).toBe('hello')
  })
})

describe('JWT verify cache', () => {
  test('hits skip decoding but still honor exp, nbf and isRevoked', async () => {
    let now = 1_000_000
    let revoked = false
    const jwt = new JWT({ secret: SECRET, verify: { cache: 2, currentDate: () => new Date(now * 1000), isRevoked: () => revoked } })
    const token = await jwt.sign({ sub: 'a', nbf: now + 10 }, { expiresIn: 100, currentDate: () => new Date(now * 1000) })

    expect(await code(jwt.verify(token))).toBe('TOKEN_NOT_YET_VALID')
    now += 20
    const first = await jwt.verify(token)
    expect(await jwt.verify(token)).toEqual(first)
    revoked = true
    expect(await code(jwt.verify(token))).toBe('TOKEN_REVOKED')
    revoked = false
    expect(await jwt.verify(token)).toEqual(first)
    now += 200
    expect(await code(jwt.verify(token))).toBe('TOKEN_EXPIRED')
  })

  test('route options get their own cache; invalid sizes are rejected', async () => {
    const jwt = new JWT({ secret: SECRET })
    const route = { cache: 4 }
    const token = await jwt.sign({ sub: 'a' }, { expiresIn: 60 })
    const first = await jwt.verify(token, route)
    expect(await jwt.verify(token, route)).toEqual(first)
    expect(await jwt.verify(token)).toEqual(first)
    expect(() => new JWT({ verify: { cache: -1 } })).toThrow(JWTError)
    expect(() => new JWT({ verify: { cache: 1.5 } })).toThrow(JWTError)
  })

  test('VerifyCache evicts the least recently used entry', () => {
    const cache = new VerifyCache(2)
    const entry = { result: { payload: {}, header: { alg: 'HS256' as const } }, epoch: {} }
    const trusted = () => true
    cache.set('a', entry)
    cache.set('b', entry)
    expect(cache.get('a', trusted)).toEqual(entry.result)
    cache.set('c', entry)
    expect(cache.size).toBe(2)
    expect(cache.get('b', trusted)).toBeUndefined()
    expect(cache.get('a', trusted)).toEqual(entry.result)
    cache.delete('a')
    expect(cache.get('a', trusted)).toBeUndefined()
  })
})

describe('guards without a route option', () => {
  test('return undefined synchronously', () => {
    const args = { router: { definition: { extensions: {} } } }
    expect(JWTGuard.handle(args as unknown as Parameters<typeof JWTGuard.handle>[0])).toBeUndefined()
    expect(AuthGuard.handle(args as unknown as Parameters<typeof AuthGuard.handle>[0])).toBeUndefined()
  })
})
