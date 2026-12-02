import { describe, expect, test } from 'bun:test'
import { AsterFlow } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request } from '../packages/request/src/index'
import { AsterResponse, HttpErrorBody } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'
import { AuthChallenge, BearerToken, JWTError, JWTErrorCodes, jwtPlugin, type JWTErrorCode } from '../plugins/jwt/src/index'

const expectInvalidRequest = (value: string) => {
  try {
    BearerToken.fromAuthorization(value)
    throw new Error('expected throw')
  } catch (error) {
    expect(error).toBeInstanceOf(JWTError)
    expect((error as JWTError).code).toBe('INVALID_REQUEST')
  }
}

describe('BearerToken.fromAuthorization', () => {
  test('absent or other scheme is undefined', () => {
    expect(BearerToken.fromAuthorization(undefined)).toBeUndefined()
    expect(BearerToken.fromAuthorization('Basic x')).toBeUndefined()
    expect(BearerToken.fromAuthorization('Bearerx abc')).toBeUndefined()
  })

  test('valid b64token, any scheme case, 1*SP, trailing padding', () => {
    expect(BearerToken.fromAuthorization('Bearer abc')).toBe('abc')
    expect(BearerToken.fromAuthorization('bearer abc')).toBe('abc')
    expect(BearerToken.fromAuthorization('BEARER   a.b-c_~+/')).toBe('a.b-c_~+/')
    expect(BearerToken.fromAuthorization('Bearer abc==')).toBe('abc==')
  })

  test('malformed Bearer throws INVALID_REQUEST', () => {
    for (const value of ['Bearer', 'Bearer ', 'Bearer  a b', 'Bearer a, Bearer b', 'Bearer a!', 'Bearer a=b', 'Bearer\tabc']) expectInvalidRequest(value)
  })

  test('fromHeaders delegates to it', () => {
    expect(BearerToken.fromHeaders({ authorization: 'bearer t' })).toEqual({ token: 't', source: 'header' })
    expect(() => BearerToken.fromHeaders({ authorization: 'Bearer', cookie: 'c=v' }, 'c')).toThrow(JWTError)
  })
})

describe('AuthChallenge', () => {
  test('quote escapes \\ and " and strips controls', () => {
    expect(AuthChallenge.quote('a"b\\c')).toBe('a\\"b\\\\c')
    expect(AuthChallenge.quote('x\r\nSet-Cookie: y\x00\x7f\t')).toBe('xSet-Cookie: y\t')
    expect(AuthChallenge.quote(42 as never)).toBe('42')
    expect(AuthChallenge.build('Basic', { n: 7 as never })).toBe('Basic n="7"')
  })

  test('isSafe accepts header-safe challenges only', () => {
    expect(AuthChallenge.isSafe('Basic')).toBe(true)
    expect(AuthChallenge.isSafe('Basic\trealm="a"')).toBe(true)
    for (const bad of ['', '  ', 'a\r\nb', 'a\x00', 'Basic\x01', 'a\x0b', 'a\x1f', 'a\x7f']) expect(AuthChallenge.isSafe(bad)).toBe(false)
  })

  test('token68 form', () => {
    expect(AuthChallenge.token68('Negotiate', 'YII+/a_b-c.~==')).toBe('Negotiate YII+/a_b-c.~==')
    expect(() => AuthChallenge.token68('Negotiate', '')).toThrow(TypeError)
    expect(() => AuthChallenge.token68('Negotiate', 'a=b')).toThrow(TypeError)
    expect(() => AuthChallenge.token68('Negotiate', 'a\r\nX: y')).toThrow(TypeError)
    expect(() => AuthChallenge.token68('Bad Scheme', 'abc')).toThrow(TypeError)
  })

  test('build keeps order, quotes every value, skips undefined', () => {
    expect(AuthChallenge.build('Basic', { realm: 'r', charset: 'UTF-8' })).toBe('Basic realm="r", charset="UTF-8"')
    expect(AuthChallenge.build('DPoP', { algs: 'ES256 EdDSA', realm: undefined, error: 'x" injected="1' }))
      .toBe('DPoP algs="ES256 EdDSA", error="x\\" injected=\\"1"')
    expect(AuthChallenge.build('Negotiate')).toBe('Negotiate')
    expect(AuthChallenge.build('Bearer', { realm: undefined })).toBe('Bearer')
  })

  test('invalid scheme or param name is rejected', () => {
    expect(() => AuthChallenge.build('', {})).toThrow(TypeError)
    expect(() => AuthChallenge.build('Bad Scheme', {})).toThrow(TypeError)
    expect(() => AuthChallenge.build('Basic', { 'bad name': 'x' })).toThrow(TypeError)
    expect(() => AuthChallenge.build('Basic', { 'a=': 'x' })).toThrow(TypeError)
  })

  test('BearerToken.challenge quotes even untyped error values', () => {
    const challenge = BearerToken.challenge({ realm: 'api', error: 'invalid_token", x="1' as never, description: 'd' })
    expect(challenge).toBe('Bearer realm="api", error="invalid_token\\", x=\\"1", error_description="d"')
    expect(BearerToken.challenge({ realm: 'api', description: 'ignored' })).toBe('Bearer realm="api"')
  })
})

describe('JWTError.toPublic and toResponse challenge', () => {
  test('toPublic matches the tables for every code and never leaks the message', () => {
    for (const code of Object.values(JWTErrorCodes) as JWTErrorCode[]) {
      const error = new JWTError('secret detail', code)
      const view = error.toPublic()
      expect(view).toEqual({ status: JWTError.STATUS[code], publicCode: JWTError.PUBLIC[code], message: JWTError.MESSAGES[JWTError.PUBLIC[code]] })
      expect(JSON.stringify(view)).not.toContain('secret detail')
    }
  })

  const respond = (code: JWTErrorCode, challenge?: string | readonly string[]) =>
    new JWTError('x', code).toResponse(new AsterResponse(), { realm: 'api', challenge })

  test('precomputed challenge overrides 401, 400 and 403', () => {
    const basic = AuthChallenge.build('Basic', { realm: 'api' })
    expect(respond('TOKEN_EXPIRED', basic).context.header['WWW-Authenticate']).toBe(basic)
    expect(respond('TOKEN_MISSING', [basic, 'Bearer realm="api"']).context.header['WWW-Authenticate']).toBe('Basic realm="api", Bearer realm="api"')
    expect(respond('INVALID_REQUEST', basic).context.header['WWW-Authenticate']).toBe(basic)
    expect(respond('INSUFFICIENT_SCOPE', basic).context.header['WWW-Authenticate']).toBe(basic)
    expect(respond('FORBIDDEN', basic).context.header['WWW-Authenticate']).toBeUndefined()
    expect(respond('FORBIDDEN').context.header['WWW-Authenticate']).toBeUndefined()
  })

  test('empty string or unsafe challenge throws INTERNAL (no Bearer substitute); [] omits it', () => {
    expect(respond('TOKEN_EXPIRED').context.header['WWW-Authenticate']).toStartWith('Bearer ')
    expect(respond('TOKEN_EXPIRED', []).context.header['WWW-Authenticate']).toBeUndefined()
    for (const [code, challenge] of [['TOKEN_EXPIRED', ''], ['TOKEN_EXPIRED', 'Basic realm="a"\r\nSet-Cookie: x'], ['TOKEN_EXPIRED', ['Basic\x00']], ['TOKEN_EXPIRED', '  '], ['TOKEN_EXPIRED', 'Basic\x01'], ['INVALID_REQUEST', '\n']] as const) {
      expect(() => respond(code, challenge)).toThrow('Unsafe WWW-Authenticate challenge')
    }
  })

  test('503 and 500 never carry a challenge', () => {
    const outage = respond('JWKS_UNAVAILABLE', 'Basic realm="api"')
    expect(outage.getStatus()).toBe(503)
    expect(outage.context.header['WWW-Authenticate']).toBeUndefined()
    const internal = respond('KEY_INVALID', 'Basic realm="api"')
    expect(internal.getStatus()).toBe(500)
    expect(internal.context.header['WWW-Authenticate']).toBeUndefined()
  })
})

describe('auth APIs through an app', () => {
  test('handler builds its own 401 with toPublic and AuthChallenge', async () => {
    const driver = new Adapter({ runtime: Runtime.Node, listen: () => {} })
    const app = new AsterFlow({ driver })
      .use(jwtPlugin, { secret: 'plugin-test-secret-with-at-least-32-bytes' })
      .controller(new Method({ path: '/custom' }).handler(({ request, response }) => {
        try {
          const token = BearerToken.fromAuthorization(request.getHeaders().authorization)
          if (token === undefined) throw new JWTError('no token', 'TOKEN_MISSING')
          return response.success({ token })
        } catch (error) {
          const { status, publicCode, message } = JWTError.from(error).toPublic()
          return response
            .setHeader('WWW-Authenticate', AuthChallenge.build('DPoP', { realm: 'shop', algs: 'ES256' }))
            .status(status)
            .send(HttpErrorBody.create(status, publicCode, message))
        }
      }))
    await (Reflect.apply(app.listen, app, [{}]) as Promise<void>)

    const call = async (headers: Record<string, string>) => {
      const request = new (app.classes.get(Request))({} as never, {
        getBody: () => undefined,
        getHeaders: () => headers,
        getMethod: () => 'GET',
        getPathname: () => '/custom'
      })
      return await app.driver.dispatch(request as never, (r) => r) as AsterResponse
    }

    const missing = await call({ authorization: 'Basic x' })
    expect(missing.getStatus()).toBe(401)
    expect(missing.body).toEqual(HttpErrorBody.create(401, 'TOKEN_MISSING', 'Authentication required'))
    expect(missing.context.header['WWW-Authenticate']).toBe('DPoP realm="shop", algs="ES256"')

    const malformed = await call({ authorization: 'Bearer a b' })
    expect(malformed.getStatus()).toBe(400)
    expect(malformed.body).toEqual(HttpErrorBody.create(400, 'INVALID_REQUEST', 'Malformed authorization request'))
    expect(malformed.context.header['WWW-Authenticate']).toBe('DPoP realm="shop", algs="ES256"')

    const ok = await call({ authorization: 'bearer tok' })
    expect(ok.getStatus()).toBe(200)
    expect(ok.body).toEqual({ token: 'tok' })
  })
})
