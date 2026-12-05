import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { AsterFlow, Logger } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request, type AsterRequest } from '../packages/request/src/index'
import { AsterResponse, HttpErrorBody } from '../packages/response/src/index'
import { Method, RouteInspector, type AnyRouter } from '../packages/router/src/index'
import { openapiPlugin, type OpenAPIObject } from '../plugins/openapi/src/index'
import { CookieSigner } from '../plugins/cookie/src/index'
import { JWT, JWTError, type JWTVerifyOptions } from '../plugins/jwt/src/index'
import defaultExport, {
  ApiKeyStrategy,
  AuthError,
  AuthGuard,
  AuthMiddleware,
  AuthResult,
  AuthStrategy,
  AuthTokenSource,
  BearerStrategy,
  authPlugin,
  DEFAULT_AUTH_CONFIG,
  type AuthPluginConfig
} from '../plugins/auth/src/index'
import { AuthSecret } from '../plugins/auth/src/controllers/ApiKeyStrategy'

const SECRET = 'auth-test-secret-with-at-least-32-bytes!!'
const driver = new Adapter({ runtime: Runtime.Node, listen: () => {} })
const jwt = new JWT({ secret: SECRET, sign: { expiresIn: '1h' } })
const rawJwt = new JWT({ secret: SECRET, verify: { requiredClaims: [] } })
const cookieSigner = new CookieSigner('cookie-secret-with-at-least-32-bytes!!')

type User = { id: string, roles?: string[] }

/** Programmable custom strategy for the ordering tests. */
class FixedStrategy extends AuthStrategy<User> {
  readonly scheme = 'Fixed'
  constructor(readonly name: string, private readonly outcome: () => ReturnType<AuthStrategy<User>['authenticate']>) {
    super()
  }

  authenticate() {
    return this.outcome()
  }
}

/** JWT that simulates the JWKS being down. */
class DownJWT extends JWT {
  override async verify(): Promise<never> {
    throw new JWTError('jwks down', 'JWKS_UNAVAILABLE')
  }
}

const bearer = new BearerStrategy({ jwt })
const apiKey = new ApiKeyStrategy<User>({ keys: { 'key-one-0123456789': { id: 'svc', roles: ['service'] } } })

function makeApp(config: Partial<AuthPluginConfig>, ...routes: AnyRouter[]) {
  return makeAppOn(driver, config, ...routes)
}

function makeAppOn(adapter: Adapter<Runtime.Node> | Adapter<Runtime.Bun>, config: Partial<AuthPluginConfig>, ...routes: AnyRouter[]) {
  const app = new AsterFlow({ driver: adapter as typeof driver }).use(authPlugin, config)
  for (const route of routes) app.controller(route)
  return app
}
type App = ReturnType<typeof makeApp>

const listen = (app: App) => Reflect.apply(app.listen, app, [{}]) as Promise<void>

function makeRequest(app: App | undefined, path: string, headers: Record<string, string> = {}): AsterRequest {
  const Ctor = app ? app.classes.get(Request) : Request
  return new Ctor({} as never, {
    getBody: () => undefined,
    getHeaders: () => headers,
    getMethod: () => 'GET',
    getTarget: () => path
  }) as AsterRequest
}

async function call(app: App, path: string, headers: Record<string, string> = {}) {
  return await app.driver.dispatch(makeRequest(app, path, headers) as never, (r) => r) as AsterResponse
}

async function ready(config: Partial<AuthPluginConfig>, ...routes: AnyRouter[]) {
  const app = makeApp(config, ...routes)
  await listen(app)
  return app
}

const body = (response: AsterResponse) => response.body as { code?: string, message?: string, user?: unknown, auth?: unknown }
const challenge = (response: AsterResponse) => response.getHeader('www-authenticate')
const auth = (token: string) => ({ authorization: `Bearer ${token}` })
const me = (path = '/me') => new Method({ path }).auth().handler(({ request, response }) => response.success({ user: request.user, auth: request.auth }))

let logs: Record<'warn' | 'error' | 'debug', ReturnType<typeof spyOn>>
beforeAll(() => {
  logs = {
    warn: spyOn(Logger.prototype, 'warn').mockImplementation(() => {}),
    error: spyOn(Logger.prototype, 'error').mockImplementation(() => {}),
    debug: spyOn(Logger.prototype, 'debug').mockImplementation(() => {})
  }
})
beforeEach(() => {
  for (const spy of Object.values(logs)) spy.mockClear()
})
afterAll(() => {
  for (const spy of Object.values(logs)) spy.mockRestore()
})

describe('plugin shape', () => {
  test('default export, name and route extension', () => {
    expect(defaultExport).toBe(authPlugin)
    expect(authPlugin.name).toBe('auth')
    expect(RouteInspector.inspect(new Method({ path: '/x' }).auth({ roles: ['admin'], optional: true })).extensions.auth).toEqual({ roles: ['admin'], optional: true })
    expect(RouteInspector.inspect(new Method({ path: '/y' }).auth()).extensions.auth).toEqual({})
    expect(() => new Method({ path: '/z' }).auth({ scopes: ['bad scope'] })).toThrow(TypeError)
  })

  test('app.auth is the guard used by the hook', async () => {
    const app = await ready({ strategies: [bearer] }, me())
    expect(app.auth).toBeInstanceOf(AuthGuard)
    const token = await jwt.sign({ sub: 'manual' })
    const result = await app.auth.authenticate(makeRequest(app, '/x', auth(token)))
    expect(result?.strategy).toBe('bearer')
    expect((result?.user as { sub: string }).sub).toBe('manual')
  })

  test('boot fails on unknown, duplicated or missing strategies', async () => {
    await expect(listen(makeApp({ strategies: [bearer] }, new Method({ path: '/a' }).auth({ strategies: ['nope'] }).handler(({ response }) => response.success({}))))).rejects.toBeInstanceOf(AuthError)
    await expect(listen(makeApp({ strategies: [bearer, new BearerStrategy({ jwt })] }))).rejects.toThrow('Duplicated')
    await expect(listen(makeApp({}, me()))).rejects.toThrow('no auth strategy')
    await expect(listen(makeApp({ strategies: [bearer], defaultStrategies: ['ghost'] }))).rejects.toBeInstanceOf(AuthError)
    // Without protected routes and without strategies, boot succeeds.
    await listen(makeApp({}))
  })
})

describe('builder style (fs mount, no path)', () => {
  test('new Method().type().auth() mounted from a file: 401 and success', async () => {
    const route = new Method().type(Method.GET).auth().handler(({ request, response }) => response.success({ user: request.user }))
    RouteInspector.mount(route, '/files/me')
    const app = await ready({ strategies: [bearer] }, route)
    const denied = await call(app, '/files/me')
    expect(denied.getStatus()).toBe(401)
    const token = await jwt.sign({ sub: 'fs' })
    const allowed = await call(app, '/files/me', auth(token))
    expect(allowed.getStatus()).toBe(200)
    expect((body(allowed).user as { sub: string }).sub).toBe('fs')
  })

  test('openapi documents .auth() security without .openapi()', async () => {
    const required = new Method().type(Method.GET).auth({ scopes: ['users:read'] }).handler(({ response }) => response.success({}))
    const optional = new Method().type(Method.GET).auth({ optional: true }).handler(({ response }) => response.success({}))
    RouteInspector.mount(required, '/doc/required')
    RouteInspector.mount(optional, '/doc/optional')
    const app = new AsterFlow({ driver }).use(authPlugin, { strategies: [bearer] }).use(openapiPlugin)
    app.controller(required)
    app.controller(optional)
    await Reflect.apply(app.listen, app, [{}])
    const response = await app.driver.dispatch(makeRequest(undefined, '/openapi.json'), (r) => r) as AsterResponse
    const doc = (typeof response.body === 'string' ? JSON.parse(response.body) : response.body) as OpenAPIObject
    expect(doc.paths['/doc/required']?.get?.security).toEqual([{ bearerAuth: ['users:read'] }])
    expect(doc.paths['/doc/optional']?.get?.security).toEqual([{ bearerAuth: [] }, {}])
    expect(doc.components?.securitySchemes?.bearerAuth).toBeDefined()
  })
})

describe('bearer strategy through the app', () => {
  test('valid token sets request.user and request.auth', async () => {
    const app = await ready({ strategies: [bearer] }, me())
    const token = await jwt.sign({ sub: 'u1', scope: 'read write', roles: 'admin user' })
    const response = await call(app, '/me', auth(token))
    expect(response.getStatus()).toBe(200)
    expect((body(response).user as { sub: string }).sub).toBe('u1')
    expect(body(response).auth).toEqual({ strategy: 'bearer', roles: ['admin', 'user'], scopes: ['read', 'write'] })
    expect(challenge(response)).toBeUndefined()
    expect(response.getHeader('cache-control')).toBe('private')
    expect(logs.error).not.toHaveBeenCalled()
  })

  test('scheme is case-insensitive', async () => {
    const app = await ready({ strategies: [bearer] }, me())
    const token = await jwt.sign({ sub: 'u1' })
    expect((await call(app, '/me', { authorization: `bEaReR ${token}` })).getStatus()).toBe(200)
  })

  test('missing credential: 401 with a challenge without error', async () => {
    const app = await ready({ strategies: [bearer], realm: 'api' }, me())
    const response = await call(app, '/me')
    expect(response.getStatus()).toBe(401)
    expect(body(response).code).toBe('TOKEN_MISSING')
    expect(challenge(response)).toBe('Bearer realm="api"')
    expect(response.getHeader('cache-control')).toBe('no-store')
  })

  test('Basic is a skip, malformed Bearer is 400', async () => {
    const app = await ready({ strategies: [bearer] }, me())
    expect((await call(app, '/me', { authorization: 'Basic abc' })).getStatus()).toBe(401)
    for (const value of ['Bearer', 'Bearer a b', 'Bearer a, Bearer b']) {
      const response = await call(app, '/me', { authorization: value })
      expect(response.getStatus()).toBe(400)
      expect(body(response).code).toBe('INVALID_REQUEST')
      expect(challenge(response)).toContain('error="invalid_request"')
    }
  })

  test('malformed Bearer keeps the JWTError as AuthError cause', () => {
    const request = { getHeaders: () => ({ authorization: 'Bearer a b' }) } as unknown as AsterRequest
    let caught: unknown
    try { AuthTokenSource.authorization().read(request) } catch (error) { caught = error }
    expect(caught).toBeInstanceOf(AuthError)
    expect((caught as AuthError).code).toBe('INVALID_REQUEST')
    expect((caught as AuthError).cause).toBeInstanceOf(JWTError)
  })

  test('malformed non-Bearer header keeps the JWTError as AuthError cause', () => {
    const request = { getHeaders: () => ({ authorization: 'Api-Key a b' }) } as unknown as AsterRequest
    let caught: unknown
    try { AuthTokenSource.authorization('Api-Key').read(request) } catch (error) { caught = error }
    expect(caught).toBeInstanceOf(AuthError)
    expect((caught as AuthError).code).toBe('INVALID_REQUEST')
    expect((caught as AuthError).cause).toBeInstanceOf(JWTError)
    expect(() => AuthTokenSource.authorization('Bad Scheme')).toThrow(TypeError)
  })

  test('AuthError.toResponse exact challenges, headers and bodies', () => {
    const key = new ApiKeyStrategy<User>({ sources: [AuthTokenSource.authorization('Api-Key')], keys: {} })
    const send = (error: AuthError, response = new AsterResponse()) => error.toResponse(response, { realm: 'r', retryAfter: 7 })
    const view = (response: AsterResponse) => [response.getStatus(), response.getHeader('www-authenticate'), response.getHeader('retry-after'), response.getHeader('cache-control'), response.body]
    const desc = (text: string) => `error_description="${text}"`

    expect(view(send(new AuthError('x', 'TOKEN_INVALID', { strategies: [bearer, key], strategy: key })))).toEqual([
      401, 'Bearer realm="r", ApiKey realm="r"', undefined, 'no-store',
      HttpErrorBody.create(401, 'TOKEN_INVALID', 'The credentials are invalid')
    ])
    expect(view(send(new AuthError('x', 'TOKEN_MISSING')))).toEqual([
      401, 'Bearer realm="r"', undefined, 'no-store', HttpErrorBody.create(401, 'TOKEN_MISSING', 'Authentication required')
    ])
    expect(view(send(new AuthError('x', 'TOKEN_EXPIRED', { strategies: [key, bearer], strategy: bearer })))).toEqual([
      401, `ApiKey realm="r", Bearer realm="r", error="invalid_token", ${desc('The credentials expired')}`, undefined, 'no-store',
      HttpErrorBody.create(401, 'TOKEN_EXPIRED', 'The credentials expired')
    ])
    expect(view(send(new AuthError('x', 'INVALID_REQUEST', { strategy: bearer })))).toEqual([
      400, `Bearer realm="r", error="invalid_request", ${desc('Malformed authorization request')}`, undefined, 'no-store',
      HttpErrorBody.create(400, 'INVALID_REQUEST', 'Malformed authorization request')
    ])
    expect(view(send(new AuthError('x', 'INVALID_REQUEST', { strategy: key })))).toEqual([
      400, 'ApiKey realm="r"', undefined, 'no-store',
      HttpErrorBody.create(400, 'INVALID_REQUEST', 'Malformed authorization request')
    ])
    expect(view(send(new AuthError('x', 'INSUFFICIENT_SCOPE', { strategy: bearer, scopes: ['a', 'b'] })))).toEqual([
      403, `Bearer realm="r", error="insufficient_scope", ${desc('The credentials lack the required scope')}, scope="a b"`, undefined, 'no-store',
      HttpErrorBody.create(403, 'INSUFFICIENT_SCOPE', 'The credentials lack the required scope')
    ])
    const preset = new AsterResponse()
    preset.setHeader('WWW-Authenticate', 'Other realm="x"')
    expect(view(send(new AuthError('x', 'FORBIDDEN', { strategy: bearer }), preset))).toEqual([
      403, 'Other realm="x"', undefined, 'no-store', HttpErrorBody.create(403, 'FORBIDDEN', 'Access denied')
    ])
    expect(view(send(new AuthError('x', 'UNAVAILABLE', { strategies: [bearer], strategy: bearer })))).toEqual([
      503, undefined, '7', 'no-store', HttpErrorBody.create(503, 'UNAVAILABLE', 'Authentication service unavailable')
    ])
    for (const code of ['INTERNAL', 'CONFIG_INVALID'] as const) {
      expect(view(send(new AuthError('x', code, { strategy: bearer })))).toEqual([
        500, undefined, undefined, 'no-store', HttpErrorBody.create(500, 'INTERNAL', 'Internal server error')
      ])
    }
  })

  test('toResponse without challenge keeps a WWW-Authenticate set earlier', () => {
    const response = new AsterResponse()
    response.setHeader('WWW-Authenticate', 'Other realm="x"')
    new AuthError('x', 'FORBIDDEN').toResponse(response, { realm: 'api' })
    expect(response.getStatus()).toBe(403)
    expect(response.getHeader('www-authenticate')).toBe('Other realm="x"')
  })

  test('Authorization edge cases match @asterflow/jwt (table)', async () => {
    const token = await jwt.sign({ sub: 'u1' })
    const app = await ready({ strategies: [bearer], realm: 'api' }, me())
    const bad = 'Bearer realm="api", error="invalid_request", error_description="Malformed authorization request"'
    const cases: [Record<string, string>, number, string | undefined][] = [
      [{ authorization: `Bearer  ${token}` }, 200, undefined],
      [{ authorization: `Bearer\t${token}` }, 400, bad],
      [{ authorization: 'Bearer abc==' }, 401, 'Bearer realm="api", error="invalid_token", error_description="The credentials are invalid"'],
      [{ authorization: 'Bearer a=b' }, 400, bad],
      [{ authorization: 'Bearerx abc' }, 401, 'Bearer realm="api"'],
      [{ authorization: '' }, 401, 'Bearer realm="api"'],
      [{ authorization: 'Bearer abc\r\nX-Evil: 1' }, 400, bad],
      [{ authorization: `Bearer ${token}, Bearer ${token}` }, 400, bad]
    ]
    for (const [headers, status, header] of cases) {
      const response = await call(app, '/me', headers)
      expect([headers.authorization, response.getStatus()]).toEqual([headers.authorization, status])
      expect(challenge(response)).toBe(header)
      if (status !== 200) expect(response.getHeader('cache-control')).toBe('no-store')
    }
    // Custom scheme (token68): tab/no space and glued prefix.
    const key = new ApiKeyStrategy<User>({ sources: [AuthTokenSource.authorization('Api-Key')], keys: { abc: { id: 'k' } } })
    const keyApp = await ready({ strategies: [key] }, me())
    expect((await call(keyApp, '/me', { authorization: 'Api-Key  abc' })).getStatus()).toBe(200)
    expect((await call(keyApp, '/me', { authorization: 'Api-Key\tabc' })).getStatus()).toBe(400)
    expect((await call(keyApp, '/me', { authorization: 'Api-Keyx abc' })).getStatus()).toBe(401)
    expect((await call(keyApp, '/me', { authorization: 'Api-Key a b' })).getStatus()).toBe(400)
    // Cases where the old local parser diverged from AuthChallenge.parse.
    const keyCases: [string, number, string][] = [
      ['api-key abc', 200, ''],
      ['Api-Key abc, Api-Key def', 400, 'ApiKey realm="asterflow"'],
      [`Api-Key ${'a'.repeat(9000)}`, 400, 'ApiKey realm="asterflow"'],
      ['Api-\u212Aey abc', 401, 'ApiKey realm="asterflow"']
    ]
    for (const [value, status, header] of keyCases) {
      const response = await call(keyApp, '/me', { authorization: value })
      expect([value.slice(0, 30), response.getStatus()]).toEqual([value.slice(0, 30), status])
      if (status !== 200) expect(challenge(response)).toBe(header)
    }
  })

  test('retryAfter must be valid delay-seconds (RFC 9110 §10.2.3)', () => {
    for (const bad of [1.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new AuthGuard({ ...DEFAULT_AUTH_CONFIG, retryAfter: bad })).toThrow(TypeError)
      const down = new AuthError('x', 'UNAVAILABLE').toResponse(new AsterResponse(), { realm: 'r', retryAfter: bad })
      expect([down.getStatus(), down.getHeader('retry-after')]).toEqual([503, undefined])
    }
    expect(new AuthGuard({ ...DEFAULT_AUTH_CONFIG, retryAfter: 0 }).config.retryAfter).toBe(0)
    expect(new AuthError('x', 'UNAVAILABLE').toResponse(new AsterResponse(), { realm: 'r', retryAfter: 0 }).getHeader('retry-after')).toBe('0')
  })

  test('invalid retryAfter keeps a Retry-After set earlier on non-503 statuses', () => {
    const response = new AsterResponse()
    response.setHeader('Retry-After', '7')
    new AuthError('x', 'TOKEN_MISSING').toResponse(response, { realm: 'r', retryAfter: -1 })
    expect([response.getStatus(), response.getHeader('retry-after')]).toEqual([401, '7'])
  })

  test('invalid retryAfter keeps a Retry-After set earlier on 503', () => {
    const response = new AsterResponse()
    response.setHeader('Retry-After', '7')
    new AuthError('x', 'UNAVAILABLE').toResponse(response, { realm: 'r', retryAfter: -1 })
    expect([response.getStatus(), response.getHeader('retry-after')]).toEqual([503, '7'])
  })

  test('unsafe strategy challenge: realm is sanitized; a raw CR/LF challenge throws a typed config error', () => {
    const key = new ApiKeyStrategy<User>({ sources: [AuthTokenSource.authorization('Api-Key')], keys: {} })
    const send = (strategy: AuthStrategy<User>) => new AuthError('x', 'TOKEN_MISSING', { strategies: [strategy] })
      .toResponse(new AsterResponse(), { realm: 'a\r\nb' }).getHeader('www-authenticate')
    expect(send(key)).toBe('ApiKey realm="ab"')
    // Custom challenge with CR/LF: jwt throws JWTError INTERNAL before writing (no replacement Bearer, no injection).
    const raw = Object.assign(Object.create(key) as AuthStrategy<User>, { challenge: () => 'ApiKey realm="x"\r\nX-Evil: 1' })
    const response = new AsterResponse()
    expect(() => new AuthError('x', 'TOKEN_MISSING', { strategies: [raw] }).toResponse(response, { realm: 'r' })).toThrow(JWTError)
    expect([response.getHeader('www-authenticate'), response.getHeader('x-evil')]).toEqual([undefined, undefined])
  })

  test('AuthError.toResponse headers and bodies per status', () => {
    const plain = (error: AuthError) => error.toResponse(new AsterResponse(), { realm: 'r', retryAfter: 9 })
    const r401 = plain(new AuthError('x', 'TOKEN_INVALID'))
    expect([r401.getStatus(), challenge(r401), body(r401).code, body(r401).message]).toEqual([401, 'Bearer realm="r"', 'TOKEN_INVALID', 'The credentials are invalid'])
    const r400 = plain(new AuthError('x', 'INVALID_REQUEST'))
    expect([r400.getStatus(), challenge(r400)]).toEqual([400, undefined])
    const r403 = plain(new AuthError('x', 'INSUFFICIENT_SCOPE', { scopes: ['a'] }))
    expect([r403.getStatus(), challenge(r403)]).toEqual([403, undefined])
    const s403 = plain(new AuthError('x', 'INSUFFICIENT_SCOPE', { scopes: ['a', 'b'], strategy: bearer }))
    expect(challenge(s403)).toBe('Bearer realm="r", error="insufficient_scope", error_description="The credentials lack the required scope", scope="a b"')
    const f403 = plain(new AuthError('x', 'FORBIDDEN', { strategy: bearer }))
    expect([f403.getStatus(), challenge(f403), body(f403).code]).toEqual([403, undefined, 'FORBIDDEN'])
    const r503 = plain(new AuthError('x', 'UNAVAILABLE', { strategies: [bearer] }))
    expect([r503.getStatus(), challenge(r503), r503.getHeader('retry-after'), body(r503).code]).toEqual([503, undefined, '9', 'UNAVAILABLE'])
    const r500 = plain(new AuthError('x', 'CONFIG_INVALID'))
    expect([r500.getStatus(), challenge(r500), body(r500).code, r500.getHeader('cache-control')]).toEqual([500, undefined, 'INTERNAL', 'no-store'])
  })

  test('expired and tampered tokens: 401 invalid_token with a generic body', async () => {
    const app = await ready({ strategies: [bearer] }, me())
    const expired = await rawJwt.sign({ sub: 'u', exp: Math.floor(Date.now() / 1000) - 60 })
    const response = await call(app, '/me', auth(expired))
    expect(response.getStatus()).toBe(401)
    expect(body(response).code).toBe('TOKEN_EXPIRED')
    expect(challenge(response)).toContain('error="invalid_token"')
    expect(JSON.stringify(response.body)).not.toContain(expired)
    expect(logs.debug).toHaveBeenCalledWith('Credentials rejected', expect.objectContaining({ Code: 'TOKEN_EXPIRED' }))
    expect(body(response).message).toBe('The credentials expired')
    expect(JSON.stringify(response.body)).not.toMatch(/jwt|claim|signature/i)

    const token = await jwt.sign({ sub: 'u' })
    const tampered = `${token.slice(0, -2)}xx`
    const bad = await call(app, '/me', auth(tampered))
    expect(bad.getStatus()).toBe(401)
    expect(body(bad).code).toBe('TOKEN_INVALID')
    expect(body(bad).message).toBe('The credentials are invalid')
    expect(JSON.stringify(bad.body)).not.toContain(tampered)
    expect(logs.error).not.toHaveBeenCalled()
  })

  test('JWKS unavailable: 503 with Retry-After and no challenge', async () => {
    const app = await ready({ strategies: [new BearerStrategy({ jwt: new DownJWT({ secret: SECRET }) })], retryAfter: 7 }, me())
    const response = await call(app, '/me', auth('a.b.c'))
    expect(response.getStatus()).toBe(503)
    expect(response.getHeader('retry-after')).toBe('7')
    expect(challenge(response)).toBeUndefined()
    expect(JSON.stringify(response.body)).not.toContain('jwks down')
    expect(logs.error).toHaveBeenCalledWith('Auth strategy failed', expect.any(JWTError), expect.objectContaining({ Code: 'UNAVAILABLE' }))
  })

  test('cookie source, header precedence and signed cookies', async () => {
    const strategy = new BearerStrategy({
      jwt: { secret: SECRET },
      sources: [AuthTokenSource.authorization(), AuthTokenSource.cookie('token')]
    })
    const signed = new BearerStrategy({ name: 'signed', jwt, sources: [AuthTokenSource.cookie('sid', { signer: cookieSigner })] })
    const app = await ready({ strategies: [strategy, signed], defaultStrategies: ['bearer'] },
      me(), new Method({ path: '/signed' }).auth({ strategies: ['signed'] }).handler(({ request, response }) => response.success({ user: request.user })))
    const a = await jwt.sign({ sub: 'cookie' })
    const b = await jwt.sign({ sub: 'header' })

    const fromCookie = await call(app, '/me', { cookie: `other=1; token=${a}` })
    expect((body(fromCookie).user as { sub: string }).sub).toBe('cookie')
    const both = await call(app, '/me', { cookie: `token=${a}`, ...auth(b) })
    expect((body(both).user as { sub: string }).sub).toBe('header')

    const ok = await call(app, '/signed', { cookie: `sid=${encodeURIComponent(cookieSigner.sign('sid', a))}` })
    expect(ok.getStatus()).toBe(200)
    const bad = await call(app, '/signed', { cookie: `sid=${a}.forged` })
    expect(bad.getStatus()).toBe(401)
    expect(body(bad).code).toBe('TOKEN_INVALID')
  })

  test('toUser maps the payload and roles come from a custom claim', async () => {
    const strategy = new BearerStrategy<{ sub: string, groups: string[] }, User>({
      jwt: rawJwt as unknown as JWT<{ sub: string, groups: string[] }>,
      rolesClaim: 'groups',
      verify: { requiredClaims: [] } satisfies JWTVerifyOptions,
      toUser: (payload) => ({ id: payload.sub })
    })
    const app = await ready({ strategies: [strategy] }, me())
    const token = await rawJwt.sign({ sub: 'mapped', groups: ['a', 1, ''] } as never)
    const response = await call(app, '/me', auth(token))
    expect(body(response).user).toEqual({ id: 'mapped' })
    expect((body(response).auth as { roles: string[] }).roles).toEqual(['a'])
  })

  test('toUser that throws is a logged 500, not invalid_token', async () => {
    const strategy = new BearerStrategy({ jwt, toUser: () => { throw new Error('db down') } })
    const app = await ready({ strategies: [strategy] }, me())
    const response = await call(app, '/me', auth(await jwt.sign({ sub: 'x' })))
    expect(response.getStatus()).toBe(500)
    expect(challenge(response)).toBeUndefined()
    expect(JSON.stringify(response.body)).not.toContain('db down')
    expect(logs.error).toHaveBeenCalledWith('Auth strategy failed', expect.objectContaining({ message: 'db down' }), expect.objectContaining({ Code: 'INTERNAL' }))
  })
})

describe('api key strategy', () => {
  const validate = async (key: string) => {
    if (key === 'boom') throw new Error('db')
    return key === 'dynamic' ? { id: 'dyn' } : key === 'nope' ? false : undefined
  }

  test('static keys, dynamic validate and failures', async () => {
    const strategy = new ApiKeyStrategy<User>({ keys: { 'key-one-0123456789': { id: 'svc' } }, validate })
    const app = await ready({ strategies: [strategy] }, me())
    expect(body(await call(app, '/me', { 'x-api-key': 'key-one-0123456789' })).user).toEqual({ id: 'svc' })
    expect(body(await call(app, '/me', { 'x-api-key': 'dynamic' })).user).toEqual({ id: 'dyn' })
    expect(logs.error).not.toHaveBeenCalled()
    for (const key of ['nope', 'unknown', 'k']) {
      const response = await call(app, '/me', { 'x-api-key': key })
      expect(response.getStatus()).toBe(401)
      expect(challenge(response)).toBe('ApiKey realm="asterflow"')
    }
    // validate() throwing is an infrastructure failure: 503, error log, nothing in the response.
    const boom = await call(app, '/me', { 'x-api-key': 'boom' })
    expect(boom.getStatus()).toBe(503)
    expect(JSON.stringify(boom.body)).not.toContain('db')
    expect(logs.error).toHaveBeenCalledWith('Auth strategy failed', expect.objectContaining({ message: 'db' }), expect.objectContaining({ Code: 'UNAVAILABLE' }))
    const missing = await call(app, '/me', { 'x-api-key': '' })
    expect(body(missing).code).toBe('TOKEN_MISSING')
  })

  test('keys without validate reject unknown keys; query is off by default', async () => {
    const app = await ready({ strategies: [apiKey] }, me())
    expect((await call(app, '/me', { 'x-api-key': 'short' })).getStatus()).toBe(401)
    expect(body(await call(app, '/me?api_key=key-one-0123456789')).code).toBe('TOKEN_MISSING')
  })

  test('query source when enabled, header disabled', async () => {
    const strategy = new ApiKeyStrategy<User>({ name: 'q', scheme: 'Key', header: false, query: 'api_key', keys: { secret: { id: 'q' } } })
    const app = await ready({ strategies: [strategy] }, me())
    expect(body(await call(app, '/me?api_key=secret')).user).toEqual({ id: 'q' })
    expect((await call(app, '/me?api_key=a&api_key=b')).getStatus()).toBe(400)
    expect((await call(app, '/me', { 'x-api-key': 'secret' })).getStatus()).toBe(401)
  })

  test('explicit sources and source errors', async () => {
    const strategy = new ApiKeyStrategy<User>({
      sources: [AuthTokenSource.authorization('Api-Key'), AuthTokenSource.cookie('k', { signer: cookieSigner })],
      keys: { abc: { id: 'src' } }
    })
    const app = await ready({ strategies: [strategy] }, me())
    expect(body(await call(app, '/me', { authorization: 'api-key abc' })).user).toEqual({ id: 'src' })
    expect((await call(app, '/me', { authorization: 'Api-Key' })).getStatus()).toBe(400)
    expect((await call(app, '/me', { cookie: 'k=abc.bad' })).getStatus()).toBe(401)
  })

  test('constructor needs keys or validate', () => {
    expect(() => new ApiKeyStrategy({})).toThrow(TypeError)
  })
})

describe('strategy ordering and access rules', () => {
  const fail = new FixedStrategy('fail', () => AuthResult.fail('TOKEN_INVALID', new Error('why')))
  const skip = new FixedStrategy('skip', () => AuthResult.skip())
  const pass = new FixedStrategy('pass', () => AuthResult.success({ id: 'p', roles: ['admin'], scopes: 'x' } as unknown as User))
  const scoped = new FixedStrategy('scoped', () => AuthResult.success({ id: 's' }, { roles: [], scopes: ['a'] }))
  const thrower = new FixedStrategy('thrower', () => { throw new Error('bug') })
  const plain = new FixedStrategy('plain', () => AuthResult.success('anon' as unknown as User))
  const down = new FixedStrategy('down', () => AuthResult.fail('UNAVAILABLE'))
  const plainUser = new FixedStrategy('plain-user', () => AuthResult.success({ id: 'u', roles: ['editor'] }))
  const strategies = [fail, skip, pass, scoped, thrower, plain, down, plainUser]

  const route = (path: string, options: Record<string, unknown>) =>
    new Method({ path }).auth(options as never).handler(({ request, response }) => response.success({ user: request.user ?? null, auth: request.auth ?? null }))

  test('first fail loses to a later success; all skip lists every challenge', async () => {
    const app = await ready({ strategies },
      route('/order', { strategies: ['fail', 'skip', 'pass'] }),
      route('/skips', { strategies: ['skip', 'skip'] }),
      route('/fails', { strategies: ['skip', 'fail', 'thrower'] }),
      route('/down', { strategies: ['down'] }))
    const ok = await call(app, '/order')
    expect(body(ok).auth).toEqual({ strategy: 'pass', roles: ['admin'], scopes: [] })

    const skips = await call(app, '/skips')
    expect(challenge(skips)).toBe('Fixed realm="asterflow", Fixed realm="asterflow"')

    // A strategy exception is a server bug: 500 logged, more severe than the earlier TOKEN_INVALID.
    const fails = await call(app, '/fails')
    expect(fails.getStatus()).toBe(500)
    expect(body(fails).code).toBe('INTERNAL')
    expect(JSON.stringify(fails.body)).not.toContain('bug')
    expect(JSON.stringify(fails.body)).not.toContain('why')
    // An exception becomes a single error log line (no 'threw' + 'failed' + 'Authentication failed').
    expect(logs.error).toHaveBeenCalledTimes(1)
    expect(logs.error).toHaveBeenCalledWith('Auth strategy failed', expect.objectContaining({ message: 'bug' }), { Strategy: 'thrower', Code: 'INTERNAL' })

    expect((await call(app, '/down')).getStatus()).toBe(503)
  })

  test('the most severe failure wins', async () => {
    const malformed = new FixedStrategy('malformed', () => AuthResult.fail('INVALID_REQUEST'))
    const expired = new FixedStrategy('expired', () => AuthResult.fail('TOKEN_EXPIRED'))
    const app = await ready({ strategies: [...strategies, malformed, expired] },
      route('/bad-then-revoked', { strategies: ['malformed', 'fail'] }),
      route('/revoked-then-bad', { strategies: ['fail', 'malformed'] }),
      route('/invalid-then-down', { strategies: ['fail', 'down', 'malformed'] }),
      route('/invalid-then-expired', { strategies: ['fail', 'expired'] }))
    expect((await call(app, '/bad-then-revoked')).getStatus()).toBe(400)
    expect((await call(app, '/revoked-then-bad')).getStatus()).toBe(400)
    expect((await call(app, '/invalid-then-down')).getStatus()).toBe(503)
    expect(logs.error).toHaveBeenCalledWith('Auth strategy failed', undefined, { Strategy: 'down', Code: 'UNAVAILABLE' })
    const expiredResponse = await call(app, '/invalid-then-expired')
    expect(body(expiredResponse).code).toBe('TOKEN_EXPIRED')
    expect(challenge(expiredResponse)).toBe('Fixed realm="asterflow", Fixed realm="asterflow"')
    expect(logs.debug).toHaveBeenCalledWith('Credentials rejected', expect.objectContaining({ Strategy: 'expired', Code: 'TOKEN_EXPIRED' }))
  })

  test('roles, scopes and authorize', async () => {
    const app = await ready({ strategies },
      route('/role', { strategies: ['pass'], roles: ['root', 'admin'] }),
      route('/no-role', { strategies: ['plain'], roles: ['admin'] }),
      route('/scope', { strategies: ['scoped'], scopes: ['a'] }),
      route('/no-scope', { strategies: ['scoped'], scopes: ['a', 'b'] }),
      route('/allow', { strategies: ['pass'], authorize: async (user: User) => user.id === 'p' }),
      route('/deny', { strategies: ['pass'], authorize: () => 'yes' as unknown as boolean }),
      route('/throws', { strategies: ['pass'], authorize: () => { throw new Error('x') } }),
      route('/empty', { strategies: ['plain'], roles: [], scopes: [] }),
      route('/user-roles', { strategies: ['plain-user'], roles: ['editor'] }))

    expect((await call(app, '/role')).getStatus()).toBe(200)
    const noRole = await call(app, '/no-role')
    expect(noRole.getStatus()).toBe(403)
    expect(body(noRole).code).toBe('FORBIDDEN')
    expect(challenge(noRole)).toBeUndefined()

    expect((await call(app, '/scope')).getStatus()).toBe(200)
    const noScope = await call(app, '/no-scope')
    expect(noScope.getStatus()).toBe(403)
    expect(challenge(noScope)).toBe('Fixed realm="asterflow"')

    expect((await call(app, '/allow')).getStatus()).toBe(200)
    expect((await call(app, '/deny')).getStatus()).toBe(403)
    logs.error.mockClear()
    const throws = await call(app, '/throws')
    // An exception in authorize() is a server failure: 500 logged once, not 403.
    expect(throws.getStatus()).toBe(500)
    expect(body(throws).code).toBe('INTERNAL')
    expect(logs.error).toHaveBeenCalledTimes(1)
    expect(logs.error).toHaveBeenCalledWith('auth authorize() threw', expect.objectContaining({ message: 'x' }))
    // An empty roles/scopes list does not restrict; roles come from user.roles when the strategy does not provide them.
    expect((await call(app, '/empty')).getStatus()).toBe(200)
    const userRoles = await call(app, '/user-roles')
    expect(userRoles.getStatus()).toBe(200)
    expect(body(userRoles).auth).toEqual({ strategy: 'plain-user', roles: ['editor'], scopes: [] })
  })

  test('defaultStrategies selects the strategies at request time', async () => {
    const app = await ready({ strategies: [bearer, new ApiKeyStrategy<User>({ name: 'api-key', keys: { k: { id: 'k' } } })], defaultStrategies: ['api-key'] }, me())
    const response = await call(app, '/me', auth(await jwt.sign({ sub: 'b' })))
    expect(response.getStatus()).toBe(401)
    expect(challenge(response)).toBe('ApiKey realm="asterflow"')
    expect(body(await call(app, '/me', { 'x-api-key': 'k' })).user).toEqual({ id: 'k' })
  })

  test('bearer insufficient_scope carries the scope param', async () => {
    const app = await ready({ strategies: [bearer] }, route('/s', { scopes: ['a', 'b'] }))
    const response = await call(app, '/s', auth(await jwt.sign({ sub: 'x', scope: 'a' })))
    expect(response.getStatus()).toBe(403)
    expect(body(response).code).toBe('INSUFFICIENT_SCOPE')
    expect(challenge(response)).toContain('scope="a b"')
  })

  test('optional: no credential continues, invalid credential is still 401', async () => {
    const app = await ready({ strategies: [bearer] }, route('/opt', { optional: true }))
    const anon = await call(app, '/opt')
    expect(anon.getStatus()).toBe(200)
    expect(body(anon).user).toBeNull()
    expect((await call(app, '/opt', auth('bad.token.here'))).getStatus()).toBe(401)
  })

  test('unknown route stays 404 and unguarded routes pass untouched', async () => {
    const app = await ready({ strategies: [bearer] }, me(), new Method({ path: '/open' }).handler(({ response }) => response.success({ ok: true })))
    expect((await call(app, '/missing')).getStatus()).toBe(404)
    const open = await call(app, '/open')
    expect(open.getStatus()).toBe(200)
    expect(challenge(open)).toBeUndefined()
  })

  test('realm with quotes and control characters is escaped', async () => {
    const app = await ready({ strategies: [bearer, apiKey], realm: 'a"b\\c\r\nX-Evil: 1' }, me())
    expect(challenge(await call(app, '/me'))).toBe('Bearer realm="a\\"b\\\\cX-Evil: 1", ApiKey realm="a\\"b\\\\cX-Evil: 1"')
  })
})

describe('AuthMiddleware', () => {
  test('guards a route without the extension (array, config and guard sources)', async () => {
    const sources = [[bearer], { strategies: [bearer], realm: 'mw' }, new AuthGuard({ realm: 'g', strategies: [bearer] })] as const
    for (const source of sources) {
      const middleware = new AuthMiddleware(source, { scopes: [] })
      const app = await ready({}, new Method({ path: '/mw', use: [middleware] })
        .handler((args) => args.response.success({ sub: (args as unknown as { user: { sub: string } }).user.sub })))
      expect((await call(app, '/mw')).getStatus()).toBe(401)
      const ok = await call(app, '/mw', auth(await jwt.sign({ sub: 'mw' })))
      expect(ok.body).toEqual({ sub: 'mw' })
      expect(middleware.guard).toBeInstanceOf(AuthGuard)
    }
  })

  test('invalid config fails at construction', () => {
    expect(() => new AuthMiddleware([])).toThrow('no auth strategy')
    expect(() => new AuthMiddleware([bearer, bearer])).toThrow('Duplicated')
    expect(() => new AuthMiddleware([bearer], { strategies: ['ghost'] })).toThrow('Unknown auth strategy')
  })
})

describe('units', () => {
  test('AuthStrategy (base challenge via AuthChallenge)', () => {
    class PlainStrategy extends AuthStrategy<User> {
      readonly name = 'plain'
      readonly scheme: string = 'X'
      authenticate() { return AuthResult.skip() }
    }
    const strategy = new PlainStrategy()
    expect(strategy.sources).toEqual([])
    expect(strategy.challenge('r')).toBe('X realm="r"')
    expect(strategy.challenge('r', { error: 'invalid_token' } as never)).toBe('X realm="r"')
    // Escapa como AuthChallenge.quote: aspas/barra escapadas, controles removidos, HTAB mantido (RFC 9110 §5.6.4).
    expect(strategy.challenge('a"\\\n')).toBe('X realm="a\\"\\\\"')
    expect(strategy.challenge('ok\x7f')).toBe('X realm="ok"')
    expect(strategy.challenge('a"\x01')).toBe('X realm="a\\""')
    expect(strategy.challenge('r\r\nX: y\x7f\\')).toBe('X realm="rX: y\\\\"')
    expect(strategy.challenge('a\tb')).toBe('X realm="a\tb"')
    class BadScheme extends PlainStrategy { override readonly scheme: string = 'X Y' }
    expect(() => new BadScheme().challenge('r')).toThrow(TypeError)
    expect(() => AuthTokenSource.authorization('Api Key')).toThrow(TypeError)
    // Base challenge() (custom strategy without override): only the realm, escaped.
    expect(new FixedStrategy('f', () => AuthResult.skip()).challenge('r"\n')).toBe('Fixed realm="r\\""')
  })

  test('AuthSecret', () => {
    expect(AuthSecret.equals('abc', 'abc')).toBe(true)
    expect(AuthSecret.equals('abc', 'abcd')).toBe(false)
    const secrets = new AuthSecret(['a', 'b', 'b'])
    expect(secrets.size).toBe(3)
    expect(secrets.indexOf('b')).toBe(1)
    expect(secrets.indexOf('z')).toBe(-1)
    expect('digest' in AuthSecret).toBe(false)
  })

  test('AuthResult', () => {
    expect(AuthResult.skip()).toEqual({ status: 'skip' })
    expect(AuthResult.success(1)).toEqual({ status: 'success', user: 1 })
    expect(AuthResult.fail('TOKEN_INVALID')).toEqual({ status: 'fail', code: 'TOKEN_INVALID' })
    expect(AuthResult.success(1, { roles: ['r'] })).toEqual({ status: 'success', user: 1, roles: ['r'] })
    expect(AuthResult.fail('TOKEN_INVALID', 'c')).toEqual({ status: 'fail', code: 'TOKEN_INVALID', cause: 'c' })
    const expired = new AuthError('e', 'TOKEN_EXPIRED')
    expect(AuthResult.fromError(expired)).toEqual({ status: 'fail', code: 'TOKEN_EXPIRED', cause: expired })
    expect(AuthResult.fromError(new AuthError('f', 'FORBIDDEN')).code).toBe('INTERNAL')
    expect(AuthResult.fromError('x')).toEqual({ status: 'fail', code: 'INTERNAL', cause: 'x' })
    // isServerFailure: only UNAVAILABLE/INTERNAL are server failures.
    expect(AuthResult.isServerFailure(AuthResult.fail('UNAVAILABLE'))).toBe(true)
    expect(AuthResult.isServerFailure(AuthResult.fail('INTERNAL'))).toBe(true)
    expect(AuthResult.isServerFailure(AuthResult.fail('TOKEN_INVALID'))).toBe(false)
    expect(AuthResult.isServerFailure(AuthResult.fail('INVALID_REQUEST'))).toBe(false)
    // worst: highest severity wins; a tie keeps the first; undefined yields.
    const first = AuthResult.fail('TOKEN_INVALID', 'a')
    const second = AuthResult.fail('TOKEN_INVALID', 'b')
    expect(AuthResult.worst(first, second)).toBe(first)
    expect(AuthResult.worst(undefined, second)).toBe(second)
    expect(AuthResult.worst(first, AuthResult.fail('INTERNAL')).code).toBe('INTERNAL')
    expect(AuthResult.worst(AuthResult.fail('UNAVAILABLE'), AuthResult.fail('INTERNAL')).code).toBe('UNAVAILABLE')
  })

  test('AuthError.toResponse status branches', () => {
    const realm = 'r'
    const res = () => new AsterResponse()
    const unknown = AuthError.from(new Error('x'))
    expect(unknown.code).toBe('INTERNAL')
    expect(AuthError.from(unknown)).toBe(unknown)
    expect(unknown.toResponse(res(), { realm }).getStatus()).toBe(500)

    const config = new AuthError('cfg', 'CONFIG_INVALID')
    expect(config.publicCode).toBe('INTERNAL')
    expect((config.toResponse(res(), { realm }).body as { code: string }).code).toBe('INTERNAL')

    const missing = new AuthError('m', 'TOKEN_MISSING').toResponse(res(), { realm })
    expect(missing.getHeader('www-authenticate')).toBe('Bearer realm="r"')

    const bad = new AuthError('b', 'INVALID_REQUEST').toResponse(res(), { realm })
    expect(bad.getStatus()).toBe(400)
    expect(bad.getHeader('www-authenticate')).toBeUndefined()

    const scope = new AuthError('s', 'INSUFFICIENT_SCOPE').toResponse(res(), { realm })
    expect(scope.getStatus()).toBe(403)
    expect(scope.getHeader('www-authenticate')).toBeUndefined()

    const down = new AuthError('d', 'UNAVAILABLE').toResponse(res(), { realm })
    expect(down.getHeader('retry-after')).toBe(String(DEFAULT_AUTH_CONFIG.retryAfter))
    for (const response of [missing, bad, scope, down]) expect(response.getHeader('cache-control')).toBe('no-store')
  })

  test('AuthGuard standalone', async () => {
    const guard = new AuthGuard()
    expect(guard.resolve()).toEqual([])
    expect(() => guard.resolve(['x'])).toThrow(AuthError)
    expect(AuthGuard.for(guard.config)).toBe(AuthGuard.for(guard.config))
    await expect(guard.authenticate(makeRequest(undefined, '/'), { optional: true })).resolves.toBeUndefined()
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})
    try {
      // Without a logger, AuthGuard.defaultLogger: config errors go to console.error; debug is discarded.
      const denied = await guard.guard(makeRequest(undefined, '/'), new AsterResponse(), { strategies: ['x'] })
      expect(denied.denied?.getStatus()).toBe(500)
      // Filters by prefix: in the full suite, other files may write to console.error in parallel.
      const authCalls = () => consoleError.mock.calls.filter(call => call[0] === '[asterflow:auth]')
      expect(authCalls()).toHaveLength(1)
      AuthGuard.defaultLogger.debug('ignored')
      expect(authCalls()).toHaveLength(1)
    } finally {
      consoleError.mockRestore()
    }
    const anon = await guard.guard(makeRequest(undefined, '/'), new AsterResponse(), { optional: true })
    expect(anon).toEqual({})
  })

  test('AuthTokenSource metadata', () => {
    const source = AuthTokenSource.header('X-Key')
    expect([source.kind, source.key]).toEqual(['header', 'x-key'])
    expect(AuthTokenSource.query('k').read(makeRequest(undefined, '/p?k='))).toBeUndefined()
    // The query source reads the Map from request.url.getSearchParams() (format pinned here and in the ApiKey query tests).
    const request = makeRequest(undefined, '/p?k=v&r=1&r=2')
    expect(request.url.getSearchParams()).toBeInstanceOf(Map)
    expect(AuthTokenSource.query('k').read(request)).toBe('v')
    expect(() => AuthTokenSource.query('r').read(request)).toThrow(AuthError)
    // If the core changes the format, it falls back to URLSearchParams over the pathname.
    const plainObject = (path: string) => Object.assign(makeRequest(undefined, path), { url: { getSearchParams: () => ({}) } }) as AsterRequest
    expect(AuthTokenSource.query('k').read(plainObject('/p?k=v'))).toBe('v')
    expect(() => AuthTokenSource.query('r').read(plainObject('/p?r=1&r=2'))).toThrow(AuthError)
    expect(AuthTokenSource.query('k').read(plainObject('/p'))).toBeUndefined()
  })
})

describe('runtimes', () => {
  const drivers = [new Adapter({ runtime: Runtime.Node, listen: () => {} }), new Adapter({ runtime: Runtime.Bun, listen: () => {} })] as const
  test.each([0, 1])('bearer and api-key query on driver %d', async (index) => {
    const adapter = drivers[index]!
    const runtime = adapter.runtime
    const strategy = new ApiKeyStrategy<User>({ name: 'q', header: false, query: 'api_key', keys: { secret: { id: 'q' } } })
    const app = makeAppOn(adapter, { strategies: [bearer, strategy] }, me())
    await listen(app)
    const token = await jwt.sign({ sub: String(runtime) })
    expect((body(await call(app, '/me', auth(token))).user as { sub: string }).sub).toBe(String(runtime))
    expect(body(await call(app, '/me?api_key=secret')).user).toEqual({ id: 'q' })
    expect((await call(app, '/me?api_key=wrong')).getStatus()).toBe(401)
  })
})
