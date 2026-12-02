import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { AsterResponse, HttpErrorBody } from '../packages/response/src/index'
import {
  BearerToken,
  JWT,
  JWTError,
  JWTErrorCodes,
  JWTKey,
  JWTScope,
  type JWTErrorCode,
  type JWTPayload
} from '../plugins/jwt/src/index'
import { Base64Url } from '../plugins/jwt/src/controllers/Base64Url'
import { JWTClaims } from '../plugins/jwt/src/controllers/JWTClaims'
import { JWTDuration } from '../plugins/jwt/src/controllers/JWTDuration'
import { JWTHeader } from '../plugins/jwt/src/controllers/JWTHeader'

const SECRET = 'a-very-long-hmac-secret-with-32+bytes!'
const NOW = 1_900_000_000

afterEach(() => {
  setSystemTime()
})

const code = async (run: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof run === 'function' ? run() : run)
  } catch (error) {
    expect(error).toBeInstanceOf(JWTError)
    return (error as JWTError).code
  }
  throw new Error('expected a JWTError')
}

/** HS256 token with an arbitrary header and payload (really signed). */
async function forge(header: Record<string, unknown>, payload: unknown, secret: string | Uint8Array = SECRET) {
  const key = await JWTKey.fromSecret(secret, 'HS256')
  const input = `${Base64Url.encodeJSON(header)}.${Base64Url.encodeJSON(payload)}`
  return `${input}.${Base64Url.encode(await key.sign(Base64Url.bytes(input)))}`
}

const at = (seconds: number) => () => new Date(seconds * 1000)

describe('JWT sign/verify', () => {
  test('HS256 by default, with iat and the exp requirement', async () => {
    setSystemTime(new Date(NOW * 1000))
    const jwt = new JWT({ secret: SECRET })
    expect(await jwt.algorithms()).toEqual(['HS256'])
    expect(await jwt.ready()).toBe(jwt)

    const token = await jwt.sign({ sub: 'u1' }, { expiresIn: '15m' })
    const { payload, header } = await jwt.verify(token)
    expect(header).toEqual({ alg: 'HS256', typ: 'JWT' })
    expect(payload).toEqual({ sub: 'u1', iat: NOW, exp: NOW + 900 })

    const eternal = new JWT({ secret: SECRET, verify: { requiredClaims: [] } })
    expect(await code(jwt.verify(await eternal.sign({ sub: 'u1' })))).toBe('CLAIM_MISSING')
    expect((await jwt.verify(await eternal.sign({}), { requiredClaims: [] })).payload.iat).toBe(NOW)
  })

  test('sign options and defaults', async () => {
    setSystemTime(new Date(NOW * 1000))
    const jwt = new JWT({ secret: SECRET, algorithm: 'HS256', sign: { issuer: 'default-iss', expiresIn: 60 } })
    const token = await jwt.sign({ iss: 'payload', role: 'admin' }, {
      notBefore: '30s', audience: ['a', 'b'], subject: 's', jwtId: true, kid: 'k9', typ: 'at+jwt', header: { alg: 'none', x: 1 }
    })
    const { payload, header } = JWT.decode(token)
    expect(header).toEqual({ x: 1, alg: 'HS256', typ: 'at+jwt', kid: 'k9' })
    expect(payload).toMatchObject({ iss: 'default-iss', role: 'admin', exp: NOW + 60, nbf: NOW + 30, aud: ['a', 'b'], sub: 's' })
    expect(payload.jti).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(JWT.decode(await jwt.sign({}, { jwtId: 'id-1' })).payload.jti).toBe('id-1')

    expect(await code(jwt.sign({}, { expiresIn: '10 years' as never }))).toBe('PAYLOAD_INVALID')
    expect(await code(jwt.sign([] as never))).toBe('PAYLOAD_INVALID')
    expect(await code(jwt.sign(null as never))).toBe('PAYLOAD_INVALID')
    expect(await code(jwt.sign({ big: 1n }))).toBe('PAYLOAD_INVALID')
  })

  test('sign rejects registered claims of the wrong type and takes an injectable clock', async () => {
    const jwt = new JWT({ secret: SECRET, verify: { requiredClaims: [] } })
    for (const payload of [{ exp: 'soon' }, { aud: 5 }, { iss: {} }, { nbf: Number.NaN }, { jti: 1 }, { aud: ['a', 1] }]) {
      const error = await jwt.sign(payload as never).catch((caught: unknown) => caught)
      expect(error).toMatchObject({ code: 'PAYLOAD_INVALID', cause: { code: 'CLAIM_INVALID' } })
    }

    const clock = new JWT({ secret: SECRET, sign: { currentDate: at(NOW), expiresIn: '1h' } })
    const { payload } = JWT.decode(await clock.sign({ sub: 'u' }, { notBefore: 10 }))
    expect(payload).toMatchObject({ iat: NOW, exp: NOW + 3600, nbf: NOW + 10 })
    expect(JWT.decode(await clock.sign({}, { currentDate: at(NOW + 5) })).payload.iat).toBe(NOW + 5)
  })

  test('tampering is detected', async () => {
    const jwt = new JWT({ secret: SECRET })
    const token = await jwt.sign({ sub: 'u1' }, { expiresIn: '1h' })
    const [h, p, s] = token.split('.') as [string, string, string]
    const otherPayload = Base64Url.encodeJSON({ ...JWT.decode(token).payload, sub: 'admin' })
    expect(await code(jwt.verify(`${h}.${otherPayload}.${s}`))).toBe('SIGNATURE_INVALID')
    expect(await code(jwt.verify(`${Base64Url.encodeJSON({ alg: 'HS256' })}.${p}.${s}`))).toBe('SIGNATURE_INVALID')
    expect(await code(jwt.verify(`${h}.${p}.${Base64Url.encode(new Uint8Array(32))}`))).toBe('SIGNATURE_INVALID')
    const other = new JWT({ secret: SECRET.toUpperCase() })
    expect(await code(other.verify(token))).toBe('SIGNATURE_INVALID')
  })

  test('alg none, unknown algs and alg confusion', async () => {
    const jwt = new JWT({ secret: SECRET })
    const payload = Base64Url.encodeJSON({ exp: NOW })
    expect(await code(jwt.verify(`${Base64Url.encodeJSON({ alg: 'none' })}.${payload}.`))).toBe('ALG_UNSUPPORTED')
    expect(await code(jwt.verify(`${Base64Url.encodeJSON({ alg: 'XS256' })}.${payload}.AA`))).toBe('ALG_UNSUPPORTED')
    expect(await code(jwt.verify(`${Base64Url.encodeJSON({ typ: 'JWT' })}.${payload}.AA`))).toBe('ALG_UNSUPPORTED')

    // RS256 configured; HS256 token signed with the public PEM as the secret.
    const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign', 'verify'])
    const pem = `-----BEGIN PUBLIC KEY-----\n${Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64')}\n-----END PUBLIC KEY-----`
    const rsa = new JWT({ publicKey: pem, algorithm: 'RS256' })
    const confused = await forge({ alg: 'HS256' }, { exp: NOW * 2 }, new TextEncoder().encode(pem))
    expect(await code(rsa.verify(confused))).toBe('ALG_NOT_ALLOWED')
    expect(await code(rsa.verify(confused, { algorithms: ['HS256'] }))).toBe('KEY_NOT_FOUND')
  })

  test('structural checks', async () => {
    const jwt = new JWT({ secret: SECRET })
    const good = await jwt.sign({}, { expiresIn: 60 })
    for (const token of ['abc', 'a.b', 'a.b.c.d', 'a.b.c.d.e', '']) expect(await code(jwt.verify(token))).toBe('TOKEN_MALFORMED')
    expect(await code(jwt.verify(42 as never))).toBe('TOKEN_MALFORMED')
    expect(await code(jwt.verify(good + 'x'.repeat(9000)))).toBe('TOKEN_MALFORMED')
    expect(await code(jwt.verify(good, { maxTokenLength: 10 }))).toBe('TOKEN_MALFORMED')
    expect(await code(jwt.verify(`${good.split('.').slice(0, 2).join('.')}.`))).toBe('TOKEN_MALFORMED')
    expect(await code(jwt.verify(await forge([1] as never, {})))).toBe('TOKEN_MALFORMED')
    expect(await code(jwt.verify(await forge({ alg: 'HS256' }, [1])))).toBe('TOKEN_MALFORMED')
    expect(await code(jwt.verify(await forge({ alg: 'HS256' }, null)))).toBe('TOKEN_MALFORMED')
  })

  test('header extensions: zip, cty, b64, typ and crit', async () => {
    const jwt = new JWT({ secret: SECRET })
    const exp = { exp: NOW }
    const now = at(NOW - 10)
    const verify = (header: Record<string, unknown>, options = {}) => forge({ alg: 'HS256', ...header }, exp).then((t) => jwt.verify(t, { currentDate: now, ...options }))

    expect(await code(verify({ zip: 'DEF' }))).toBe('TOKEN_MALFORMED')
    expect(await code(verify({ cty: 'JWT' }))).toBe('TOKEN_MALFORMED')
    expect(await code(verify({ cty: 'application/jwt' }))).toBe('TOKEN_MALFORMED')
    expect((await verify({ cty: 'json' })).header.cty).toBe('json')
    expect(await code(verify({ b64: false, crit: ['b64'] }))).toBe('CRIT_UNSUPPORTED')

    expect(await code(verify({ typ: 7 }))).toBe('TYP_INVALID')
    expect((await verify({ typ: 'application/AT+JWT' }, { typ: 'at+jwt' })).header.typ).toBe('application/AT+JWT')
    expect(await code(verify({}, { typ: 'at+jwt' }))).toBe('TYP_INVALID')
    expect(await code(verify({ typ: 'JWT' }, { typ: 'at+jwt' }))).toBe('TYP_INVALID')

    expect(await code(verify({ crit: [] }))).toBe('CRIT_UNSUPPORTED')
    expect(await code(verify({ crit: 'exp' }))).toBe('CRIT_UNSUPPORTED')
    expect(await code(verify({ crit: ['alg'] }))).toBe('CRIT_UNSUPPORTED')
    expect(await code(verify({ crit: ['ext'], ext: 1 }))).toBe('CRIT_UNSUPPORTED')
    expect(await code(verify({ crit: ['ext'] }, { crit: { ext: true } }))).toBe('CRIT_UNSUPPORTED')
    expect(await code(verify({ crit: [1] }))).toBe('CRIT_UNSUPPORTED')
    expect((await verify({ crit: ['ext'], ext: 1 }, { crit: { ext: true } })).header.ext).toBe(1)
  })

  test('duplicate header members: JSON.parse keeps the last one, so only that value counts', async () => {
    // RFC 7515 §5.2 allows rejecting OR using the last member; here the last one wins (JSON.parse behaviour),
    // e ele passa pela allowlist como qualquer outro `alg`: `none` no fim continua recusado.
    const jwt = new JWT({ secret: SECRET, verify: { currentDate: at(NOW - 10) } })
    const key = await JWTKey.fromSecret(SECRET, 'HS256')
    const raw = async (header: string) => {
      const input = `${Base64Url.encode(header)}.${Base64Url.encodeJSON({ exp: NOW })}`
      return `${input}.${Base64Url.encode(await key.sign(Base64Url.bytes(input)))}`
    }
    expect((await jwt.verify(await raw('{"alg":"none","alg":"HS256"}'))).header.alg).toBe('HS256')
    expect(await code(jwt.verify(await raw('{"alg":"HS256","alg":"none"}')))).toBe('ALG_UNSUPPORTED')
    expect(await code(jwt.verify(await raw('{"alg":"HS256","alg":"RS256"}')))).toBe('ALG_NOT_ALLOWED')
  })

  test('a token never brings its own key: jwk, jku and x5u headers are ignored (CVE-2018-0114)', async () => {
    const ec = { name: 'ECDSA', namedCurve: 'P-256' }
    const legit = await crypto.subtle.generateKey(ec, true, ['sign', 'verify']) as CryptoKeyPair
    const attacker = await crypto.subtle.generateKey(ec, true, ['sign', 'verify']) as CryptoKeyPair
    const legitJwk = { ...await crypto.subtle.exportKey('jwk', legit.publicKey), kid: 'legit' }
    const attackerJwk = await crypto.subtle.exportKey('jwk', attacker.publicKey)

    const evil = new JWT({ privateKey: attacker.privateKey, algorithm: 'ES256' })
    const embedded = await evil.sign({ exp: 2 ** 40 }, { kid: 'evil', header: { jwk: attackerJwk } })
    const remote = await evil.sign({ exp: 2 ** 40 }, { header: { jku: 'https://evil.test/jwks', x5u: 'https://evil.test/cert.pem' } })

    const urls: string[] = []
    const fetch = (async (url: URL) => {
      urls.push(String(url))
      return new Response(JSON.stringify({ keys: [legitJwk] }))
    }) as unknown as typeof globalThis.fetch
    const verifiers = [
      new JWT({ jwks: { keys: [legitJwk] } }),
      new JWT({ publicKey: legit.publicKey, algorithm: 'ES256' }),
      new JWT({ jwks: 'https://issuer.test/jwks', jwksOptions: { fetch } })
    ]
    for (const jwt of verifiers) {
      for (const token of [embedded, remote]) expect(['KEY_NOT_FOUND', 'SIGNATURE_INVALID']).toContain(await code(jwt.verify(token)))
    }
    expect(urls.length).toBeGreaterThan(0)
    expect(urls.every((url) => url === 'https://issuer.test/jwks')).toBe(true)
  })

  test('isRevoked, decode and instance sharing', async () => {
    const jwt = new JWT({ secret: SECRET, verify: { requiredClaims: [] } })
    const token = await jwt.sign({ jti: 'j' })
    expect(await code(jwt.verify(token, { isRevoked: (payload) => payload.jti === 'j' }))).toBe('TOKEN_REVOKED')
    expect((await jwt.verify(token, { isRevoked: async () => false })).payload.jti).toBe('j')
    expect(JWT.decode(token).payload.jti).toBe('j')
    expect(await code(() => JWT.decode('a.b'))).toBe('TOKEN_MALFORMED')

    const context = { secret: SECRET }
    expect(JWT.for(context)).toBe(JWT.for(context))
    expect(JWT.for(context)).not.toBe(JWT.for({ secret: SECRET }))
  })

  test('key rotation by kid and loose keys', async () => {
    setSystemTime(new Date(NOW * 1000))
    const k1 = await JWTKey.fromSecret('1'.repeat(32), 'HS256', { kid: 'k1' })
    const k2 = await JWTKey.fromSecret('2'.repeat(32), 'HS256', { kid: 'k2' })
    const signer = new JWT({ keys: [k2], sign: { expiresIn: 60 } })
    const token = await signer.sign({})
    expect(JWT.decode(token).header.kid).toBe('k2')

    const verifier = new JWT({ keys: [k1, k2] })
    expect((await verifier.verify(token)).header.kid).toBe('k2')
    expect(await code(verifier.verify(await new JWT({ keys: [await JWTKey.fromSecret('3'.repeat(32), 'HS256', { kid: 'k3' })] }).sign({ exp: NOW + 5 })))).toBe('KEY_NOT_FOUND')

    // Without `kid`: tries each compatible static key (secret rotation).
    const old = new JWT({ secret: '1'.repeat(32) })
    const rotated = new JWT({ keys: [await JWTKey.fromSecret('2'.repeat(32)), await JWTKey.fromSecret('1'.repeat(32))] })
    expect((await rotated.verify(await old.sign({ exp: NOW + 5 }))).payload.exp).toBe(NOW + 5)
    expect(await rotated.algorithms()).toEqual(['HS256'])
  })

  test('algorithm selection and key errors', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair
    const jwkPrivate = await crypto.subtle.exportKey('jwk', pair.privateKey)
    const signer = new JWT({ privateKey: { ...jwkPrivate, alg: 'EdDSA' }, secret: SECRET, algorithm: 'EdDSA' })
    expect(await signer.algorithms()).toEqual(['HS256', 'EdDSA', 'Ed25519'])
    const token = await signer.sign({ exp: 2 ** 40 })
    expect(JWT.decode(token).header.alg).toBe('EdDSA')
    expect((await new JWT({ publicKey: pair.publicKey, algorithm: 'Ed25519' }).verify(token)).header.alg).toBe('EdDSA')
    expect(await new JWT({ publicKey: pair.publicKey, algorithm: 'Ed25519' }).algorithms()).toEqual(['EdDSA', 'Ed25519'])
    expect(await code(new JWT({ publicKey: { kty: 'OKP', alg: 'bogus' } }).ready())).toBe('ALG_UNSUPPORTED')
    expect(await new JWT({ verify: { algorithms: ['ES256'] } }).algorithms()).toEqual(['ES256'])

    expect(await code(new JWT({ publicKey: pair.publicKey }).ready())).toBe('KEY_INVALID')
    expect(await code(new JWT({ secret: 'short' }).ready())).toBe('KEY_TOO_SHORT')
    expect(await code(new JWT({ publicKey: pair.publicKey, algorithm: 'Ed25519' }).sign({}))).toBe('SIGNING_KEY_MISSING')
    expect(await code(new JWT().sign({}))).toBe('SIGNING_KEY_MISSING')
    expect(await code(new JWT().verify(token))).toBe('ALG_NOT_ALLOWED')
    expect(await code(new JWT().verify(token, { algorithms: ['EdDSA'] }))).toBe('KEY_NOT_FOUND')
  })

  test('a wrong `algorithm` fails instead of silently picking another key', async () => {
    // A secret with an asymmetric algorithm and no key pair.
    expect(await code(new JWT({ secret: SECRET, algorithm: 'RS256' }).ready())).toBe('KEY_ALG_MISMATCH')
    expect(await code(new JWT({ secret: SECRET, algorithm: 'RS256' }).sign({}))).toBe('KEY_ALG_MISMATCH')
    // No signing key is bound to `algorithm`.
    expect(await code(new JWT({ keys: [await JWTKey.fromSecret(SECRET)], algorithm: 'HS512' }).ready())).toBe('KEY_ALG_MISMATCH')
    // Verification only, with `algorithm`: no signer, no error at boot.
    const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair
    expect(await new JWT({ publicKey: pair.publicKey, algorithm: 'EdDSA' }).canVerify()).toBe(true)
    const hs384 = new JWT({ secret: 'x'.repeat(48), algorithm: 'HS384' })
    expect(JWT.decode(await hs384.sign({}, { expiresIn: 60 })).header.alg).toBe('HS384')
  })

  test('verify options are merged once per options object', async () => {
    const jwt = new JWT({ secret: SECRET, verify: { issuer: 'iss', currentDate: at(NOW) } })
    const route = { audience: 'billing' }
    const token = await jwt.sign({ iss: 'iss', aud: 'billing', exp: NOW + 60 })
    expect((await jwt.verify(token, route)).payload.aud).toBe('billing')
    expect((await jwt.verify(token, route)).payload.aud).toBe('billing')
    const wrongIssuer = await jwt.sign({ iss: 'other', aud: 'billing', exp: NOW + 60 })
    expect(await code(jwt.verify(wrongIssuer, route))).toBe('CLAIM_INVALID')
    const routeAlgs = { algorithms: ['HS512'] as const, audience: 'billing' }
    expect(await code(jwt.verify(token, routeAlgs))).toBe('ALG_NOT_ALLOWED')
    expect(await code(jwt.verify(token, routeAlgs))).toBe('ALG_NOT_ALLOWED')
  })

  test('canVerify reflects the imported keys', async () => {
    expect(await new JWT().canVerify()).toBe(false)
    expect(await new JWT({ secret: SECRET }).canVerify()).toBe(true)
    expect(await new JWT({ jwks: { keys: [] } }).canVerify()).toBe(true)
    const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']) as CryptoKeyPair
    // Non-extractable private key: signs, but has no public key to verify with.
    expect(await new JWT({ privateKey: pair.privateKey, algorithm: 'EdDSA' }).canVerify()).toBe(false)
    const signOnly = await JWTKey.fromCryptoKey(pair.privateKey, 'EdDSA')
    expect(await new JWT({ keys: [signOnly] }).canVerify()).toBe(false)
    expect(await new JWT({ keys: [signOnly] }).algorithms()).toEqual([])
    // One key that verifies among the ones that do not is enough.
    expect(await new JWT({ keys: [signOnly, await JWTKey.fromSecret(SECRET)] }).canVerify()).toBe(true)
  })
})

describe('JWTClaims', () => {
  const validate = (payload: JWTPayload, options = {}, now = NOW) => code(() => JWTClaims.validate(payload, { requiredClaims: [], ...options }, now))
  const ok = (payload: JWTPayload, options = {}, now = NOW) => JWTClaims.validate(payload, { requiredClaims: [], ...options }, now)

  test('exp / nbf with clock tolerance', async () => {
    expect(await validate({ exp: NOW })).toBe('TOKEN_EXPIRED')
    ok({ exp: NOW + 1 })
    ok({ exp: NOW }, { clockTolerance: 5 })
    expect(await validate({ exp: NOW - 5 }, { clockTolerance: 5 })).toBe('TOKEN_EXPIRED')
    expect(await validate({ nbf: NOW + 1 })).toBe('TOKEN_NOT_YET_VALID')
    ok({ nbf: NOW })
    ok({ nbf: NOW + 3 }, { clockTolerance: 5 })
    expect(await validate({}, { clockTolerance: -1 })).toBe('PAYLOAD_INVALID')
    expect(await validate({}, { clockTolerance: Infinity })).toBe('PAYLOAD_INVALID')
  })

  test('iat and maxAge', async () => {
    ok({ iat: NOW + 100 })
    expect(await validate({}, { maxAge: '1h' })).toBe('CLAIM_MISSING')
    expect(await validate({ iat: NOW + 10 }, { maxAge: '1h' })).toBe('CLAIM_INVALID')
    ok({ iat: NOW + 10 }, { maxAge: '1h', clockTolerance: 10 })
    expect(await validate({ iat: NOW - 3601 }, { maxAge: '1h' })).toBe('TOKEN_TOO_OLD')
    ok({ iat: NOW - 3600 }, { maxAge: 3600 })
  })

  test('claim types', async () => {
    for (const payload of [{ exp: '1' }, { nbf: Number.NaN }, { iat: Infinity }, { exp: true }, { iss: 1 }, { sub: [] }, { jti: {} }, { aud: 1 }, { aud: ['a', 2] }]) {
      expect(await validate(payload as never)).toBe('CLAIM_INVALID')
    }
    expect(await validate({}, { requiredClaims: ['jti'] })).toBe('CLAIM_MISSING')
    expect(await code(() => JWTClaims.validate({}, {}, NOW))).toBe('CLAIM_MISSING')
  })

  test('iss / aud / sub', async () => {
    ok({ iss: 'b' }, { issuer: ['a', 'b'] })
    expect(await validate({ iss: 'c' }, { issuer: 'a' })).toBe('CLAIM_INVALID')
    expect(await validate({}, { issuer: 'a' })).toBe('CLAIM_MISSING')
    ok({ aud: 'x' }, { audience: 'x' })
    ok({ aud: ['y', 'x'] }, { audience: 'x' })
    ok({ aud: 'x' }, { audience: ['z', 'x'] })
    expect(await validate({ aud: [] }, { audience: 'x' })).toBe('CLAIM_INVALID')
    expect(await validate({ aud: 'y' }, { audience: ['x'] })).toBe('CLAIM_INVALID')
    expect(await validate({}, { audience: 'x' })).toBe('CLAIM_MISSING')
    // Without a configured `audience`, an `aud` belongs to another service (RFC 7519 §4.1.3).
    expect(await validate({ aud: 'other-service' })).toBe('CLAIM_INVALID')
    expect(await validate({ aud: [] })).toBe('CLAIM_INVALID')
    ok({ aud: 'other-service' }, { strictAudience: false })
    ok({})
    ok({ sub: 's' }, { subject: 's' })
    expect(await validate({ sub: 't' }, { subject: 's' })).toBe('CLAIM_INVALID')
  })

  test('__proto__ stays an own data property', () => {
    const payload = JWTClaims.parse(Base64Url.encode('{"__proto__":{"admin":true},"exp":1}'))
    expect(Object.hasOwn(payload, '__proto__')).toBe(true)
    expect((payload as { admin?: boolean }).admin).toBeUndefined()
  })
})

describe('JWTDuration / JWTScope / JWTHeader', () => {
  test('durations', async () => {
    expect(JWTDuration.toSeconds(90.9)).toBe(90)
    expect(JWTDuration.toSeconds('30s')).toBe(30)
    expect(JWTDuration.toSeconds('15m')).toBe(900)
    expect(JWTDuration.toSeconds('2h')).toBe(7200)
    expect(JWTDuration.toSeconds('7d')).toBe(604_800)
    expect(JWTDuration.toSeconds('1w')).toBe(604_800)
    expect(JWTDuration.toSeconds('1.5h')).toBe(5400)
    for (const input of [-1, Number.NaN, Infinity, '5y', '', 'm', null, '15 m', ' 1h', '1h ']) {
      expect(await code(() => JWTDuration.toSeconds(input as never))).toBe('PAYLOAD_INVALID')
    }
  })

  test('scopes', () => {
    expect([...JWTScope.of({ scope: 'a  b c' })]).toEqual(['a', 'b', 'c'])
    expect([...JWTScope.of({ scope: ['a', 1 as never], scp: ['b'] })]).toEqual(['a', 'b'])
    expect([...JWTScope.of({ scp: 'z' })]).toEqual(['z'])
    expect(JWTScope.of({}).size).toBe(0)
    expect(JWTScope.hasAll({ scope: 'read write' }, ['read'])).toBe(true)
    expect(JWTScope.hasAll({ scope: 'read' }, ['read', 'write'])).toBe(false)
    JWTScope.assertValid(['read:me', 'a/b'])
    for (const bad of ['a b', 'a"b', 'a\\b', '', 1]) expect(() => JWTScope.assertValid([bad as never])).toThrow(TypeError)
  })

  test('header type normalisation', () => {
    expect(JWTHeader.normalizeType('application/AT+JWT')).toBe('at+jwt')
    expect(JWTHeader.parse(Base64Url.encodeJSON({ alg: 'HS256' }))).toEqual({ alg: 'HS256' })
  })
})

describe('JWTError', () => {
  test('status and public code maps', () => {
    const codes = Object.values(JWTErrorCodes) as JWTErrorCode[]
    expect(Object.keys(JWTError.STATUS).sort()).toEqual([...codes].sort())
    expect(Object.keys(JWTError.PUBLIC).sort()).toEqual([...codes].sort())
    expect(new JWTError('x', 'TOKEN_EXPIRED').publicCode).toBe('TOKEN_EXPIRED')
    expect(new JWTError('x', 'SIGNATURE_INVALID').publicCode).toBe('TOKEN_INVALID')
    expect(new JWTError('x', 'KEY_INVALID').status).toBe(500)
    expect(new JWTError('x', 'KEY_INVALID').name).toBe('JWTError')
    const cause = new Error('boom')
    expect(JWTError.from(cause)).toMatchObject({ code: 'INTERNAL', cause })
    const same = new JWTError('x', 'FORBIDDEN')
    expect(JWTError.from(same)).toBe(same)
  })

  const respond = (code: JWTErrorCode, scopes?: readonly string[]) => new JWTError('secret detail token=abc', code).toResponse(new AsterResponse(), { realm: 'api', scopes })

  test('toResponse follows RFC 6750 and never leaks the message', () => {
    const missing = respond('TOKEN_MISSING')
    expect(missing.getStatus()).toBe(401)
    expect(missing.context.header['WWW-Authenticate']).toBe('Bearer realm="api"')
    expect(missing.body).toEqual(HttpErrorBody.create(401, 'TOKEN_MISSING', 'Authentication required'))

    const expired = respond('TOKEN_EXPIRED')
    expect(expired.context.header['WWW-Authenticate']).toBe('Bearer realm="api", error="invalid_token", error_description="The access token expired"')
    expect(JSON.stringify(expired.body)).not.toContain('secret detail')

    const invalid = respond('INVALID_REQUEST')
    expect(invalid.getStatus()).toBe(400)
    expect(invalid.context.header['WWW-Authenticate']).toContain('error="invalid_request"')

    const scope = respond('INSUFFICIENT_SCOPE', ['a', 'b'])
    expect(scope.getStatus()).toBe(403)
    expect(scope.context.header['WWW-Authenticate']).toContain('error="insufficient_scope"')
    expect(scope.context.header['WWW-Authenticate']).toContain('scope="a b"')

    const forbidden = respond('FORBIDDEN')
    expect(forbidden.getStatus()).toBe(403)
    expect(forbidden.context.header['WWW-Authenticate']).toBeUndefined()

    const unavailable = respond('JWKS_UNAVAILABLE')
    expect(unavailable.getStatus()).toBe(503)
    expect(unavailable.context.header['WWW-Authenticate']).toBeUndefined()
    expect(unavailable.body).toEqual(HttpErrorBody.create(503, 'JWKS_UNAVAILABLE', 'Authentication service unavailable'))
    expect(unavailable.context.header['Retry-After']).toBe(String(JWTError.RETRY_AFTER))
    const custom = new JWTError('x', 'JWKS_UNAVAILABLE').toResponse(new AsterResponse(), { realm: 'api', retryAfter: 120 })
    expect(custom.context.header['Retry-After']).toBe('120')
    expect(respond('TOKEN_EXPIRED').context.header['Retry-After']).toBeUndefined()

    const internal = respond('KEY_INVALID')
    expect(internal.getStatus()).toBe(500)
    expect(internal.body).toEqual(HttpErrorBody.create(500, 'INTERNAL', 'Internal server error'))
  })
})

describe('BearerToken', () => {
  test('Authorization header parsing', async () => {
    expect(BearerToken.fromHeaders({ authorization: 'Bearer abc.def-_~+/=' })).toEqual({ token: 'abc.def-_~+/=', source: 'header' })
    expect(BearerToken.fromHeaders({ authorization: 'bearer x' })?.token).toBe('x')
    expect(BearerToken.fromHeaders({ authorization: 'Basic dXNlcg==' })).toBeUndefined()
    expect(BearerToken.fromHeaders({ authorization: 'Bearerx' })).toBeUndefined()
    expect(BearerToken.fromHeaders({})).toBeUndefined()
    // `"Bearer" 1*SP b64token` (RFC 6750 §2.1): one or more spaces.
    expect(BearerToken.fromHeaders({ authorization: 'Bearer  x' })?.token).toBe('x')
    expect(BearerToken.fromHeaders({ authorization: 'BEARER   y=' })?.token).toBe('y=')
    for (const authorization of ['Bearer', 'Bearer ', 'Bearer  ', 'Bearer\tx', 'Bearer x ', 'Bearer a b', 'Bearer a, Bearer b', 'Bearer a"b']) {
      expect(await code(() => BearerToken.fromHeaders({ authorization }))).toBe('INVALID_REQUEST')
    }
  })

  test('cookie fallback', () => {
    const cookie = 'access_token_old=no; access_token="tok%2Fen"; access_token=second'
    expect(BearerToken.fromHeaders({ authorization: 'Bearer h', cookie }, 'access_token')).toEqual({ token: 'h', source: 'header' })
    expect(BearerToken.fromHeaders({ authorization: 'Basic x', cookie }, 'access_token')).toEqual({ token: 'tok/en', source: 'cookie' })
    expect(BearerToken.fromHeaders({ cookie }, false)).toBeUndefined()
    expect(BearerToken.fromHeaders({ cookie: 'access_token=' }, 'access_token')).toBeUndefined()
    expect(BearerToken.fromHeaders({}, 'access_token')).toBeUndefined()
  })

  test('cookies are read with the parser of @asterflow/cookie', () => {
    const read = (cookie: string) => BearerToken.fromHeaders({ cookie }, 'a')?.token
    expect(read('a=%E0%A4%A; b=1')).toBe('%E0%A4%A')
    expect(read('flag; a = 2 ')).toBe('2')
    expect(read('"')).toBeUndefined()
    expect(read('a="')).toBe('"')
  })

  test('challenge escaping', () => {
    expect(BearerToken.challenge({ realm: 'my "realm"\\\r\n', error: 'invalid_token', description: 'x"y', scope: 'a b' }))
      .toBe('Bearer realm="my \\"realm\\"\\\\", error="invalid_token", error_description="x\\"y", scope="a b"')
    expect(BearerToken.challenge({ realm: 'r', description: 'ignored without error' })).toBe('Bearer realm="r"')
  })
})
