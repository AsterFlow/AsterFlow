import { describe, expect, test } from 'bun:test'
import { AsterFlow } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request } from '../packages/request/src/index'
import { AsterResponse, HttpErrorBody } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'
import { AuthChallenge, BearerToken, JWTError, jwtPlugin, type JWTErrorCode, type JWTErrorResponseOptions } from '../plugins/jwt/src/index'

const header = (r: AsterResponse) => r.context.header['WWW-Authenticate']
const run = (code: JWTErrorCode, options: Partial<JWTErrorResponseOptions> = {}) =>
  new JWTError('x', code).toResponse(new AsterResponse(), { realm: 'api', ...options })
const apply = (code: JWTErrorCode, options: Partial<JWTErrorResponseOptions> = {}) =>
  new JWTError('x', code).applyHeaders(new AsterResponse(), { realm: 'api', ...options })

const expectInvalid = (fn: () => unknown) => {
  try {
    fn()
    throw new Error('expected throw')
  } catch (error) {
    expect(error).toBeInstanceOf(JWTError)
    expect((error as JWTError).code).toBe('INVALID_REQUEST')
  }
}

describe('challenge: false | []', () => {
  test('omits WWW-Authenticate on 400, 401 and 403 insufficient_scope', () => {
    for (const challenge of [false, []] as const) {
      for (const [code, status] of [['TOKEN_EXPIRED', 401], ['TOKEN_MISSING', 401], ['INVALID_REQUEST', 400], ['INSUFFICIENT_SCOPE', 403], ['FORBIDDEN', 403]] as const) {
        const response = run(code, { challenge })
        expect(response.getStatus()).toBe(status)
        expect(header(response)).toBeUndefined()
        expect(response.body).toEqual(new JWTError('x', code).toResponse(new AsterResponse(), { realm: 'api' }).body)
      }
    }
  })

  test('503 keeps Retry-After and 500 stays generic', () => {
    expect(run('JWKS_UNAVAILABLE', { challenge: false }).context.header['Retry-After']).toBe('30')
    expect(run('KEY_INVALID', { challenge: false }).getStatus()).toBe(500)
  })
})

describe('applyHeaders and body overrides', () => {
  test('sets status and headers without a body', () => {
    for (const [code, status] of [['TOKEN_EXPIRED', 401], ['INVALID_REQUEST', 400], ['INSUFFICIENT_SCOPE', 403], ['FORBIDDEN', 403], ['JWKS_UNAVAILABLE', 503], ['INTERNAL', 500]] as const) {
      const full = run(code, { scopes: ['read'] })
      const partial = apply(code, { scopes: ['read'] })
      expect(partial.getStatus()).toBe(status)
      expect(partial.body).toBeUndefined()
      expect(partial.context.header).toEqual(full.context.header)
    }
    expect(apply('JWKS_UNAVAILABLE', { retryAfter: 5 }).context.header['Retry-After']).toBe('5')
  })

  test('publicCode and message override only the body (controls stripped)', () => {
    const response = run('TOKEN_EXPIRED', { publicCode: 'TOKEN_INVALID', message: 'Session\r\nSet-Cookie: x\x00 ended' })
    expect(response.getStatus()).toBe(401)
    expect(response.body).toEqual(HttpErrorBody.create(401, 'TOKEN_INVALID', 'SessionSet-Cookie: x ended'))
    expect(header(response)).toContain('error_description="The access token expired"')
  })

  test('unsafe or empty custom challenge throws INTERNAL before writing; arrays are joined', () => {
    for (const challenge of ['', 'x\r\ny', [''], [' ', ''], ['Basic realm="a"', 'X\r\nSet-Cookie: 1']]) {
      const response = new AsterResponse()
      let thrown: unknown
      try {
        new JWTError('x', 'TOKEN_EXPIRED').toResponse(response, { realm: 'api', challenge })
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(JWTError)
      expect([(thrown as JWTError).code, (thrown as JWTError).status]).toEqual(['INTERNAL', 500])
      // Nem Bearer substituto nem header injetado; status e corpo intocados.
      expect([header(response), response.getStatus(), response.body]).toEqual([undefined, 200, undefined])
    }
    // Statuses without a challenge (503/500/generic 403) ignore the unsafe challenge and keep the original signal.
    const outage = run('JWKS_UNAVAILABLE', { challenge: 'x\r\ny', retryAfter: 7 })
    expect([outage.getStatus(), outage.getHeader('Retry-After'), header(outage)]).toEqual([503, '7', undefined])
    expect(run('INTERNAL', { challenge: '' }).getStatus()).toBe(500)
    expect(header(run('TOKEN_EXPIRED', { challenge: ['', 'Bearer'] }))).toBe('Bearer')
    expect(header(run('TOKEN_EXPIRED', { challenge: ['Basic realm="a"', ' '] }))).toBe('Basic realm="a"')
    expect(header(run('TOKEN_EXPIRED', { challenge: ['Basic realm="a"', 'Bearer'] }))).toBe('Basic realm="a", Bearer')
  })

  test('retryAfter: false omits Retry-After and keeps one set earlier; invalid numbers are omitted', () => {
    expect(run('JWKS_UNAVAILABLE', { retryAfter: false }).context.header['Retry-After']).toBeUndefined()
    const prior = new AsterResponse()
    prior.setHeader('Retry-After', '7')
    new JWTError('x', 'JWKS_UNAVAILABLE').toResponse(prior, { realm: 'api', retryAfter: false })
    expect([prior.getStatus(), prior.context.header['Retry-After']]).toEqual([503, '7'])
    for (const retryAfter of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(run('JWKS_UNAVAILABLE', { retryAfter }).context.header['Retry-After']).toBeUndefined()
    }
    expect(run('JWKS_UNAVAILABLE', { retryAfter: 0 }).context.header['Retry-After']).toBe('0')
    expect(run('JWKS_UNAVAILABLE').context.header['Retry-After']).toBe('30')
  })

  test('publicCode accepts caller codes and strips controls', () => {
    const response = new JWTError('x', 'JWKS_UNAVAILABLE').toResponse(new AsterResponse(), { realm: 'api', publicCode: 'UNAVAILABLE', message: 'down' })
    expect(response.body).toEqual(HttpErrorBody.create(503, 'UNAVAILABLE', 'down'))
    const dirty = new JWTError('x', 'FORBIDDEN').toResponse(new AsterResponse(), { realm: 'api', publicCode: 'A\r\nB\x00' })
    expect(dirty.body).toEqual(HttpErrorBody.create(403, 'AB', JWTError.MESSAGES.FORBIDDEN))
  })

  test('describe opts the override into error_description', () => {
    expect(header(run('TOKEN_EXPIRED', { message: 'Login "again"\n', describe: true }))).toBe('Bearer realm="api", error="invalid_token", error_description="Login \\"again\\""')
    expect(header(run('INVALID_REQUEST', { message: 'm', describe: true }))).toContain('error_description="m"')
    expect(header(run('TOKEN_EXPIRED', { describe: true }))).toContain('error_description="The access token expired"')
  })
})

describe('AuthChallenge.parse', () => {
  test('absent or other scheme is undefined', () => {
    expect(AuthChallenge.parse('Basic', undefined)).toBeUndefined()
    expect(AuthChallenge.parse('Basic', 'Bearer abc')).toBeUndefined()
    expect(AuthChallenge.parse('Bearer', 'Bearerx abc')).toBeUndefined()
    expect(AuthChallenge.parse('Negotiate', 'Neg abc')).toBeUndefined()
  })

  test('case-insensitive scheme, 1*SP and trailing padding', () => {
    expect(AuthChallenge.parse('Basic', 'basic dXNlcjpwYXNz')).toBe('dXNlcjpwYXNz')
    expect(AuthChallenge.parse('negotiate', 'NEGOTIATE   YII+/==')).toBe('YII+/==')
    expect(AuthChallenge.parse('Bearer', 'Bearer a.b_c~-')).toBe('a.b_c~-')
  })

  test('malformed credential of the scheme throws INVALID_REQUEST', () => {
    for (const value of ['Basic', 'Basic ', 'Basic\tabc', 'Basic a b', 'Basic a=b', 'Basic a, Basic b', 'Basic a\r\n', 'Basic a!', 'Basic ==', 'Basic a=b=', `Basic ${'a'.repeat(AuthChallenge.MAX_LENGTH)}`]) {
      expectInvalid(() => AuthChallenge.parse('Basic', value))
    }
  })

  test('MAX_LENGTH is inclusive', () => {
    const exact = `Basic ${'a'.repeat(AuthChallenge.MAX_LENGTH - 6)}`
    expect(exact.length).toBe(AuthChallenge.MAX_LENGTH)
    expect(AuthChallenge.parse('Basic', exact)).toBe('a'.repeat(AuthChallenge.MAX_LENGTH - 6))
    expectInvalid(() => AuthChallenge.parse('Basic', `${exact}a`))
  })

  test('scheme match is ASCII-only (U+212A KELVIN SIGN is not K)', () => {
    expect(AuthChallenge.parse('Kerberos', '\u212Aerberos abc')).toBeUndefined()
  })

  test('invalid scheme argument throws TypeError', () => {
    expect(() => AuthChallenge.parse('Bad Scheme', 'x')).toThrow(TypeError)
    expect(() => AuthChallenge.parse('', undefined)).toThrow(TypeError)
  })

  test('BearerToken.fromAuthorization delegates to it', () => {
    expect(BearerToken.fromAuthorization('bearer t')).toBe('t')
    expectInvalid(() => BearerToken.fromAuthorization('Bearer a b'))
  })
})

describe('follow-up 2 through an app', () => {
  test('challenge:false, applyHeaders with own body and AuthChallenge.parse', async () => {
    const driver = new Adapter({ runtime: Runtime.Node, listen: () => {} })
    const app = new AsterFlow({ driver })
      .use(jwtPlugin, { secret: 'plugin-test-secret-with-at-least-32-bytes' })
      .controller(new Method({ path: '/forbid' }).handler(({ response }) =>
        new JWTError('x', 'INSUFFICIENT_SCOPE').toResponse(response, { realm: 'shop', challenge: false })))
      .controller(new Method({ path: '/basic' }).handler(({ request, response }) => {
        try {
          const credential = AuthChallenge.parse('Basic', request.getHeaders().authorization)
          if (credential === undefined) throw new JWTError('no credential', 'TOKEN_MISSING')
          return response.success({ credential })
        } catch (error) {
          const jwtError = JWTError.from(error)
          jwtError.applyHeaders(response, { realm: 'shop', challenge: AuthChallenge.build('Basic', { realm: 'shop' }) })
          return response.send({ custom: jwtError.publicCode } as never)
        }
      }))
    await (Reflect.apply(app.listen, app, [{}]) as Promise<void>)

    const call = async (path: string, headers: Record<string, string> = {}) => {
      const request = new (app.classes.get(Request))({} as never, {
        getBody: () => undefined,
        getHeaders: () => headers,
        getMethod: () => 'GET',
        getPathname: () => path
      })
      return await app.driver.dispatch(request as never, (r) => r) as AsterResponse
    }

    const forbid = await call('/forbid')
    expect(forbid.getStatus()).toBe(403)
    expect(forbid.body).toEqual(HttpErrorBody.create(403, 'INSUFFICIENT_SCOPE', 'The access token lacks the required scope'))
    expect(header(forbid)).toBeUndefined()

    const missing = await call('/basic', { authorization: 'Bearer t' })
    expect(missing.getStatus()).toBe(401)
    expect(missing.body).toEqual({ custom: 'TOKEN_MISSING' })
    expect(header(missing)).toBe('Basic realm="shop"')

    const malformed = await call('/basic', { authorization: 'Basic a b' })
    expect(malformed.getStatus()).toBe(400)
    expect(malformed.body).toEqual({ custom: 'INVALID_REQUEST' })

    const ok = await call('/basic', { authorization: 'basic dTpw' })
    expect(ok.getStatus()).toBe(200)
    expect(ok.body).toEqual({ credential: 'dTpw' })
  })
})
