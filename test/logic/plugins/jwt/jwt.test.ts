import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { exportPKCS8, exportSPKI, generateKeyPair, SignJWT, UnsecuredJWT } from 'jose'
import { AsterResponse, HttpErrorBody } from '../../../../packages/response/src/index'
import {
  BearerToken,
  JWT,
  JWTError,
  JWTScope,
  type JWTErrorCode
} from '../../../../plugins/jwt/src/index'
import { JWTGuard } from '../../../../plugins/jwt/src/controllers/JWTGuard'
import { AuthGuard } from '../../../../plugins/auth/src/controllers/AuthGuard'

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

const at = (seconds: number) => () => new Date(seconds * 1000)

/** HS256 token with an arbitrary header and payload, signed by jose directly. */
const forge = (header: Record<string, unknown>, payload: Record<string, unknown>, secret = SECRET) =>
  new SignJWT(payload).setProtectedHeader({ alg: 'HS256', ...header }).sign(new TextEncoder().encode(secret))

/** HS256 token signed without jose's header checks (jose refuses to sign an unknown `crit`). */
function forgeRaw(header: Record<string, unknown>, payload: Record<string, unknown>) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const input = `${encode({ alg: 'HS256', ...header })}.${encode(payload)}`
  return `${input}.${createHmac('sha256', SECRET).update(input).digest('base64url')}`
}

describe('JWT sign/verify', () => {
  test('HS256 round trip with registered claims', async () => {
    const jwt = new JWT({ secret: SECRET, sign: { issuer: 'api', expiresIn: '15m' }, verify: { issuer: 'api' } })
    const token = await jwt.sign({ sub: 'u1', scope: 'read' }, { audience: 'web', jwtId: true })
    const { payload, header } = await jwt.verify(token, { audience: 'web' })
    expect(header).toEqual({ alg: 'HS256', typ: 'JWT' })
    expect(payload.sub).toBe('u1')
    expect(payload.exp! - payload.iat!).toBe(900)
    expect(typeof payload.jti).toBe('string')
  })

  test.each(['ES256', 'RS256', 'PS256', 'EdDSA'] as const)('%s with PEM, JWK and CryptoKey', async (alg) => {
    const pair = await generateKeyPair(alg, { extractable: true })
    const pem = new JWT({ privateKey: await exportPKCS8(pair.privateKey), algorithm: alg, sign: { expiresIn: 60 } })
    const token = await pem.sign({ sub: 'a' })
    expect(JWT.decode(token).header.alg).toBe(alg)
    // A private key alone also verifies (its public half is derived).
    expect((await pem.verify(token)).payload.sub).toBe('a')
    expect((await new JWT({ publicKey: await exportSPKI(pair.publicKey), algorithm: alg }).verify(token)).payload.sub).toBe('a')
    expect((await new JWT({ publicKey: pair.publicKey, algorithm: alg }).verify(token)).payload.sub).toBe('a')
    const jwk = { ...await crypto.subtle.exportKey('jwk', pair.publicKey as CryptoKey), alg }
    expect((await new JWT({ publicKey: jwk }).verify(token)).payload.sub).toBe('a')
  })

  test('RFC 7515 A.1 (HS256) vector verifies through the public API', async () => {
    const secret = Buffer.from('AyM1SysPpbyDfgZld3umj1qzKObwVMkoqQ-EstJQLr_T-1qS0gZH75aKtMN3Yj0iPS4hcgUuTwjAzZr1Z9CAow', 'base64url')
    const token = 'eyJ0eXAiOiJKV1QiLA0KICJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
    const { payload } = await new JWT({ secret: new Uint8Array(secret), algorithm: 'HS256' }).verify(token, { currentDate: at(1300819000) })
    expect(payload).toEqual({ iss: 'joe', exp: 1300819380, 'http://example.com/is_root': true })
  })

  test('RFC 7515 A.3 (ES256) vector verifies through the public API', async () => {
    const jwk = { kty: 'EC', crv: 'P-256', x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU', y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0' }
    const token = 'eyJhbGciOiJFUzI1NiJ9.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ.DtEhU3ljbEg8L38VWAfUAqOyKAM6-Xx-F4GawxaepmXFCgfTjDxw5djxLa8ISlSApmWQxfKTUJqPP3-Kg6NU1Q'
    expect((await new JWT({ publicKey: jwk, algorithm: 'ES256' }).verify(token, { currentDate: at(1300819000) })).payload.iss).toBe('joe')
  })

  test('jose errors fold into TOKEN_INVALID, except expiry', async () => {
    const jwt = new JWT({ secret: SECRET, verify: { currentDate: at(NOW) } })
    const [h, p] = (await forge({}, { exp: NOW + 60 })).split('.')
    expect(await code(jwt.verify(`${h}.${p}.${'A'.repeat(43)}`))).toBe('TOKEN_INVALID')
    expect(await code(jwt.verify(await forge({}, { exp: NOW + 60 }, 'x'.repeat(40))))).toBe('TOKEN_INVALID')
    expect(await code(jwt.verify('a.b'))).toBe('TOKEN_INVALID')
    expect(await jwt.verify(await forge({}, {})).catch((error: { cause: { code: string } }) => error.cause.code)).toBe('ERR_JWT_CLAIM_VALIDATION_FAILED')
    expect(await code(jwt.verify('x'.repeat(9000)))).toBe('TOKEN_INVALID')
    expect(await code(jwt.verify(1 as never))).toBe('TOKEN_INVALID')
    expect(await code(jwt.verify(new UnsecuredJWT({ exp: NOW + 60 }).encode()))).toBe('TOKEN_INVALID')
    expect(await code(jwt.verify(await forge({}, { exp: NOW - 1 })))).toBe('TOKEN_EXPIRED')
    expect(await code(jwt.verify(await forge({}, { exp: NOW + 60, nbf: NOW + 30 })))).toBe('TOKEN_INVALID')
    expect(await code(jwt.verify(await forge({}, { exp: NOW + 60, iat: NOW - 100 }), { maxAge: 10 }))).toBe('TOKEN_EXPIRED')
    expect(await code(jwt.verify(await forge({}, {})))).toBe('TOKEN_INVALID')
    expect(await code(jwt.verify(await forge({}, { exp: NOW + 60, iss: 'x' }), { issuer: 'y' }))).toBe('TOKEN_INVALID')
    expect(await code(jwt.verify(await forge({ typ: 'JWT' }, { exp: NOW + 60 }), { typ: 'at+jwt' }))).toBe('TOKEN_INVALID')
    expect((await jwt.verify(await forge({ typ: 'application/AT+JWT' }, { exp: NOW + 60 }), { typ: 'at+jwt' })).header.typ).toBe('application/AT+JWT')
    expect(await code(jwt.verify(forgeRaw({ crit: ['ext'], ext: 1 }, { exp: NOW + 60 })))).toBe('TOKEN_INVALID')
    expect((await jwt.verify(forgeRaw({ crit: ['ext'], ext: 1 }, { exp: NOW + 60 }), { crit: { ext: true } })).header.ext).toBe(1)
    expect(await code(jwt.verify(await forge({}, { exp: NOW + 60 }), { algorithms: ['HS512'] }))).toBe('TOKEN_INVALID')
  })

  test('audience: strict by default (RFC 8725 §3.9)', async () => {
    const jwt = new JWT({ secret: SECRET, verify: { currentDate: at(NOW) } })
    const token = await forge({}, { exp: NOW + 60, aud: 'other' })
    expect(await code(jwt.verify(token))).toBe('TOKEN_INVALID')
    expect((await jwt.verify(token, { strictAudience: false })).payload.aud).toBe('other')
    expect((await jwt.verify(token, { audience: 'other' })).payload.aud).toBe('other')
    expect(await code(jwt.verify(token, { audience: 'mine' }))).toBe('TOKEN_INVALID')
  })

  test('sign refuses tokens verify() would reject', async () => {
    const jwt = new JWT({ secret: SECRET })
    expect(await code(jwt.sign({}))).toBe('PAYLOAD_INVALID')
    expect(await code(jwt.sign({ exp: 'soon' } as never))).toBe('PAYLOAD_INVALID')
    expect(await code(jwt.sign({ aud: 5 } as never, { expiresIn: 60 }))).toBe('PAYLOAD_INVALID')
    expect(await code(jwt.sign([] as never))).toBe('PAYLOAD_INVALID')
    expect(await code(jwt.sign({}, { expiresIn: 'soon' as never }))).toBe('PAYLOAD_INVALID')
    expect(await code(new JWT({ secret: SECRET, verify: { requiredClaims: ['exp', 'sub'] } }).sign({}, { expiresIn: 60 }))).toBe('PAYLOAD_INVALID')
    const { exp, iat } = JWT.decode(await jwt.sign({}, { expiresIn: '1.5h' })).payload
    expect(exp! - iat!).toBe(5400)
    const days = JWT.decode(await jwt.sign({}, { expiresIn: '2 days' })).payload
    expect(days.exp! - days.iat!).toBe(172800)
    expect(JWT.decode(await new JWT({ secret: SECRET, verify: { requiredClaims: [] } }).sign({})).payload.exp).toBeUndefined()
  })

  test('isRevoked, decode and instance sharing', async () => {
    const jwt = new JWT({ secret: SECRET, verify: { requiredClaims: [] } })
    const token = await jwt.sign({ jti: 'j' })
    expect(await code(jwt.verify(token, { isRevoked: (payload) => payload.jti === 'j' }))).toBe('TOKEN_INVALID')
    expect((await jwt.verify(token, { isRevoked: async () => false })).payload.jti).toBe('j')
    expect(JWT.decode(token).payload.jti).toBe('j')
    expect(await code(() => JWT.decode('a.b'))).toBe('TOKEN_INVALID')

    const context = { secret: SECRET }
    expect(JWT.for(context)).toBe(JWT.for(context))
    expect(JWT.for(context)).not.toBe(JWT.for({ secret: SECRET }))
  })

  test('key and algorithm errors fail at ready()', async () => {
    const pair = await generateKeyPair('EdDSA', { extractable: true })
    expect(await code(new JWT({ publicKey: pair.publicKey }).ready())).toBe('KEY_INVALID')
    expect(await code(new JWT({ publicKey: 'not a pem', algorithm: 'ES256' }).ready())).toBe('KEY_INVALID')
    // jose rejects the key when it verifies.
    const signed = await new JWT({ privateKey: pair.privateKey, algorithm: 'EdDSA', verify: { requiredClaims: [] } }).sign({})
    expect(await code(new JWT({ publicKey: pair.privateKey, algorithm: 'EdDSA', verify: { requiredClaims: [] } }).verify(signed))).toBe('KEY_INVALID')
    expect(await code(new JWT({ secret: 'short' }).ready())).toBe('KEY_INVALID')
    expect(await code(new JWT({ secret: SECRET, algorithm: 'HS384' }).ready())).toBe('KEY_INVALID')
    expect(await code(new JWT({ secret: SECRET, algorithm: 'RS256' }).ready())).toBe('KEY_INVALID')
    expect(await code(new JWT({ publicKey: pair.publicKey, algorithm: 'EdDSA' }).sign({}))).toBe('SIGNING_KEY_MISSING')
    expect(await code(new JWT().sign({}))).toBe('SIGNING_KEY_MISSING')

    expect(await new JWT().canVerify()).toBe(false)
    expect(await new JWT({ secret: SECRET }).canVerify()).toBe(true)
    expect(await new JWT({ jwks: { keys: [] } }).canVerify()).toBe(true)
    expect(await new JWT({ secret: SECRET }).algorithms()).toEqual(['HS256'])
    expect(await new JWT({ verify: { algorithms: ['ES256'] } }).algorithms()).toEqual(['ES256'])
    expect(await new JWT({ jwks: { keys: [] } }).algorithms()).toBeUndefined()
    expect(await new JWT({ publicKey: pair.publicKey, algorithm: 'EdDSA', secret: SECRET }).algorithms()).toEqual(['HS256', 'EdDSA'])
  })

  test('an HMAC token is never checked against a public key (alg confusion)', async () => {
    const pair = await generateKeyPair('RS256', { extractable: true })
    const spki = await exportSPKI(pair.publicKey)
    const jwt = new JWT({ publicKey: spki, algorithm: 'RS256' })
    expect(await code(jwt.verify(await forge({}, { exp: 2 ** 40 }, spki)))).toBe('TOKEN_INVALID')
    expect(await code(jwt.verify(await forge({}, { exp: 2 ** 40 }, spki), { algorithms: ['HS256'] }))).toBe('TOKEN_INVALID')
  })
})

describe('JWKS', () => {
  async function issuer(kid: string) {
    const pair = await generateKeyPair('ES256', { extractable: true })
    const jwk = { ...await crypto.subtle.exportKey('jwk', pair.publicKey as CryptoKey), kid, alg: 'ES256' }
    const signer = new JWT({ privateKey: pair.privateKey, algorithm: 'ES256', sign: { kid, expiresIn: 60 } })
    return { jwk, signer }
  }

  test('local set: by kid, oct entries ignored', async () => {
    const a = await issuer('a')
    const b = await issuer('b')
    const jwt = new JWT({ jwks: { keys: [a.jwk, b.jwk, { kty: 'oct', k: 'c2VjcmV0', kid: 'h' }] } })
    expect((await jwt.verify(await b.signer.sign({ sub: 'b' }))).payload.sub).toBe('b')
    expect(await code(jwt.verify(await (await issuer('c')).signer.sign({})))).toBe('TOKEN_INVALID')
    expect(await code(jwt.verify(await forge({ kid: 'h' }, { exp: 2 ** 40 }, 'secret')))).toBe('TOKEN_INVALID')
  })

  test('a token never brings its own key: jwk and jku headers are ignored (CVE-2018-0114)', async () => {
    const legit = await issuer('legit')
    const evil = await issuer('evil')
    const token = await evil.signer.sign({}, { kid: 'legit', header: { jwk: evil.jwk, jku: 'https://evil.test/jwks' } })
    expect(await code(new JWT({ jwks: { keys: [legit.jwk] } }).verify(token))).toBe('TOKEN_INVALID')
  })

  test('remote set through jose, and an outage answers JWKS_UNAVAILABLE', async () => {
    const a = await issuer('a')
    const server = Bun.serve({
      port: 0,
      fetch: (request) => {
        const { pathname } = new URL(request.url)
        if (pathname === '/jwks') return Response.json({ keys: [a.jwk] })
        return pathname === '/html' ? new Response('<html>') : new Response('down', { status: 500 })
      }
    })
    try {
      const jwt = new JWT({ jwks: `http://localhost:${server.port}/jwks` })
      expect((await jwt.verify(await a.signer.sign({ sub: 'r' }))).payload.sub).toBe('r')
      const broken = new JWT({ jwks: `http://localhost:${server.port}/broken` })
      expect(await code(broken.verify(await a.signer.sign({})))).toBe('JWKS_UNAVAILABLE')
      const invalid = new JWT({ jwks: `http://localhost:${server.port}/html` })
      expect(await code(invalid.verify(await a.signer.sign({})))).toBe('JWKS_UNAVAILABLE')
    } finally {
      await server.stop(true)
    }
    expect(await code(new JWT({ jwks: 'http://127.0.0.1:1/jwks' }).verify(await a.signer.sign({})))).toBe('JWKS_UNAVAILABLE')
  })

  test('a static key and a JWKS together: kid picks the source', async () => {
    const own = await issuer('own')
    const idp = await issuer('idp')
    const jwt = new JWT({ publicKey: own.jwk, algorithm: 'ES256', sign: { kid: 'own' }, jwks: { keys: [idp.jwk] } })
    expect((await jwt.verify(await own.signer.sign({ sub: 'o' }))).payload.sub).toBe('o')
    expect((await jwt.verify(await idp.signer.sign({ sub: 'i' }))).payload.sub).toBe('i')
  })
})

describe('JWTScope', () => {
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
})

describe('guards without a route option', () => {
  test('return undefined synchronously', () => {
    const args = { router: { definition: { extensions: {} } } }
    expect(JWTGuard.handle(args as unknown as Parameters<typeof JWTGuard.handle>[0])).toBeUndefined()
    expect(AuthGuard.handle(args as unknown as Parameters<typeof AuthGuard.handle>[0])).toBeUndefined()
  })
})

describe('JWTError', () => {
  test('status and public code maps', () => {
    expect(new JWTError('x', 'PAYLOAD_INVALID').publicCode).toBe('INTERNAL')
    expect(new JWTError('x', 'TOKEN_EXPIRED').publicCode).toBe('TOKEN_EXPIRED')
    expect(new JWTError('x', 'TOKEN_INVALID').publicCode).toBe('TOKEN_INVALID')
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
    expect(unavailable.context.header['Retry-After']).toBe('30')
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
    const cookie = 'access_token_old=no; access_token=tok%2Fen; access_token=second'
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

describe('JWT signer', () => {
  test('a secret next to a key pair verifies HS256 but the pair signs', async () => {
    const pair = await generateKeyPair('EdDSA', { extractable: true })
    const jwt = new JWT({ privateKey: pair.privateKey, secret: SECRET, algorithm: 'EdDSA', sign: { expiresIn: 60 } })
    expect(JWT.decode(await jwt.sign({})).header.alg).toBe('EdDSA')
    expect((await jwt.verify(await new JWT({ secret: SECRET }).sign({}, { expiresIn: 60 }))).header.alg).toBe('HS256')
  })
})
