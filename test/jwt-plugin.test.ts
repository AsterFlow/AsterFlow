import { customFetch } from 'jose'
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { AsterFlow, Logger } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request } from '../packages/request/src/index'
import type { AsterResponse } from '../packages/response/src/index'
import { Method, RouteInspector, type AnyRouter } from '../packages/router/src/index'
import { JWT, JWTError, jwtPlugin, type JWTPluginConfig } from '../plugins/jwt/src/index'
import defaultExport from '../plugins/jwt/src/index'

const SECRET = 'plugin-test-secret-with-at-least-32-bytes'
const driver = new Adapter({ runtime: Runtime.Node, listen: () => {} })
const signer = new JWT({ secret: SECRET, sign: { expiresIn: '1h' } })
/** No default `expiresIn`: the payload's `exp` applies. */
const rawSigner = new JWT({ secret: SECRET })

type App = ReturnType<typeof makeApp>

function makeApp(config: Partial<JWTPluginConfig> = { secret: SECRET }, ...routes: AnyRouter[]) {
  const app = new AsterFlow({ driver }).use(jwtPlugin, config)
  for (const route of routes) app.controller(route)
  return app
}

const listen = (app: App) => Reflect.apply(app.listen, app, [{}]) as Promise<void>

async function call(app: App, path: string, headers: Record<string, string> = {}, method = 'GET') {
  const request = new (app.classes.get(Request))({} as never, {
    getBody: () => undefined,
    getHeaders: () => headers,
    getMethod: () => method,
    getTarget: () => path
  })
  return await app.driver.dispatch(request as never, (r) => r) as AsterResponse
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` })
const echo = (path: string) => new Method({ path }).jwt().handler(({ request, response }) => response.success({ sub: request.jwt.sub ?? null }))

let logs: Record<'warn' | 'error' | 'debug', ReturnType<typeof spyOn>>
beforeAll(() => {
  logs = {
    warn: spyOn(Logger.prototype, 'warn').mockImplementation(() => {}),
    error: spyOn(Logger.prototype, 'error').mockImplementation(() => {}),
    debug: spyOn(Logger.prototype, 'debug').mockImplementation(() => {})
  }
})
afterAll(() => {
  for (const spy of Object.values(logs)) spy.mockRestore()
})

describe('plugin shape and lifecycle', () => {
  test('default export, name and route extension', () => {
    expect(defaultExport).toBe(jwtPlugin)
    expect(jwtPlugin.name).toBe('jwt')
    const route = new Method({ path: '/x' }).jwt({ scopes: ['read'], optional: true })
    expect(RouteInspector.inspect(route).extensions.jwt).toEqual({ scopes: ['read'], optional: true })
    expect(RouteInspector.inspect(new Method({ path: '/y' }).jwt()).extensions.jwt).toEqual({})
    expect(() => new Method({ path: '/z' }).jwt({ scopes: ['bad scope'] })).toThrow(TypeError)
  })

  test('pathless new Method().type().jwt() mounted like @asterflow/fs', async () => {
    const route = new Method().type(Method.GET).jwt().handler(({ request, response }) => response.success({ sub: request.jwt.sub ?? null }))
    RouteInspector.mount(route, '/fs-me')
    const app = makeApp({ secret: SECRET }, route)
    await listen(app)
    expect((await call(app, '/fs-me')).getStatus()).toBe(401)
    expect((await call(app, '/fs-me', bearer(await signer.sign({ sub: 'fs' })))).getStatus()).toBe(200)
  })

  test('app.jwt is the instance used by the guard; the config never reaches the handler plugins', async () => {
    let seen: unknown
    const app = makeApp({ secret: SECRET }, new Method({ path: '/p' }).handler((args) => {
      seen = args.plugins
      return args.response.success({})
    }))
    expect(app.jwt).toBeInstanceOf(JWT)
    await listen(app)
    await call(app, '/p')
    expect(JSON.stringify(seen)).not.toContain(SECRET)
    for (const key of ['secret', 'cookie', 'realm', 'jwt']) expect(seen).not.toHaveProperty(key)
    expect(app.plugin(jwtPlugin)?.jwt).toBe(app.jwt)
    const token = await app.jwt.sign({ sub: 'self' }, { expiresIn: 60 })
    expect((await app.jwt.verify(token)).payload.sub).toBe('self')
    expect(makeApp().jwt).not.toBe(app.jwt)
  })

  test('a bad key rejects listen()', async () => {
    await expect(listen(makeApp({ secret: 'short' }))).rejects.toBeInstanceOf(JWTError)
  })

  test('guarded routes without a verification key fail the boot', async () => {
    const error = await listen(makeApp({}, echo('/me'))).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(JWTError)
    expect(error).toMatchObject({ code: 'KEY_INVALID' })
    expect((error as Error).message).toContain('/me')
    // Without protected routes, no key is required.
    await listen(makeApp({}, new Method({ path: '/open' }).handler(({ response }) => response.success({}))))
    await listen(makeApp({ secret: SECRET }, echo('/me')))
  })
})

describe('guard', () => {
  let app: App
  beforeAll(async () => {
    app = makeApp(
      { secret: SECRET, realm: 'shop' },
      echo('/me'),
      new Method({ path: '/opt' }).jwt({ optional: true }).handler(({ request, response }) => response.success({ user: request.jwt?.sub ?? null })),
      new Method({ path: '/read' }).jwt({ scopes: ['read'] }).handler(({ response }) => response.success({ ok: true })),
      new Method({ path: '/admin' }).jwt({ scopes: ['admin', 'root'] }).handler(({ response }) => response.success({ ok: true })),
      new Method({ path: '/role' }).jwt({ authorize: (payload) => payload.role === 'admin' }).handler(({ response }) => response.success({ ok: true })),
      new Method({ path: '/boom' }).jwt({ authorize: () => { throw new Error('db down') } }).handler(({ response }) => response.success({ ok: true })),
      new Method({ path: '/aud' }).jwt({ verify: { audience: 'billing' } }).handler(({ response }) => response.success({ ok: true })),
      new Method({ path: '/open' }).handler(({ request, response }) => response.success({ jwt: request.jwt ?? null })),
      new Method({ path: '/cors', type: ['options'] }).jwt().handler(({ response }) => response.success({ ok: true }))
    )
    await listen(app)
  })

  test('valid Bearer token reaches the handler', async () => {
    const response = await call(app, '/me', bearer(await signer.sign({ sub: 'u1' })))
    expect(response.getStatus()).toBe(200)
    expect(response.body).toEqual({ sub: 'u1' })
  })

  test('missing token: 401 with a bare challenge', async () => {
    const response = await call(app, '/me')
    expect(response.getStatus()).toBe(401)
    expect(response.context.header['WWW-Authenticate']).toBe('Bearer realm="shop"')
    expect(response.body).toMatchObject({ code: 'TOKEN_MISSING' })
  })

  test('expired, tampered and malformed tokens', async () => {
    const expired = await rawSigner.sign({ sub: 'u1', exp: 1 })
    const response = await call(app, '/me', bearer(expired))
    expect(response.getStatus()).toBe(401)
    expect(response.context.header['WWW-Authenticate']).toContain('error="invalid_token"')
    expect(response.body).toMatchObject({ code: 'TOKEN_EXPIRED' })

    const token = await signer.sign({ sub: 'u1' })
    const tampered = await call(app, '/me', bearer(token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA')))
    expect(tampered.getStatus()).toBe(401)
    expect(tampered.body).toMatchObject({ code: 'TOKEN_INVALID' })

    const malformed = await call(app, '/me', { authorization: 'Bearer a b' })
    expect(malformed.getStatus()).toBe(400)
    expect(malformed.context.header['WWW-Authenticate']).toContain('error="invalid_request"')
  })

  test('debug logs never contain the token', async () => {
    logs.debug.mockClear()
    const token = await rawSigner.sign({ sub: 'u1', exp: 1 })
    await call(app, '/me', bearer(token))
    expect(logs.debug).toHaveBeenCalled()
    expect(JSON.stringify(logs.debug.mock.calls)).not.toContain(token)
  })

  test('optional routes', async () => {
    expect((await call(app, '/opt')).body).toEqual({ user: null })
    expect((await call(app, '/opt', bearer(await signer.sign({ sub: 'u2' })))).body).toEqual({ user: 'u2' })
    expect((await call(app, '/opt', bearer('a.b.c'))).getStatus()).toBe(401)
  })

  test('scopes', async () => {
    expect((await call(app, '/read', bearer(await signer.sign({ scope: 'read write' })))).getStatus()).toBe(200)
    const denied = await call(app, '/admin', bearer(await signer.sign({ scope: 'read' })))
    expect(denied.getStatus()).toBe(403)
    expect(denied.context.header['WWW-Authenticate']).toContain('error="insufficient_scope"')
    expect(denied.context.header['WWW-Authenticate']).toContain('scope="admin root"')
    expect(denied.body).toMatchObject({ code: 'INSUFFICIENT_SCOPE' })
  })

  test('authorize and per-route verify options', async () => {
    const allowed = await call(app, '/role', bearer(await signer.sign({ role: 'admin' })))
    expect(allowed.getStatus()).toBe(200)
    expect(allowed.getHeader('Cache-Control')).toBe('private')
    const forbidden = await call(app, '/role', bearer(await signer.sign({ role: 'user' })))
    expect(forbidden.getStatus()).toBe(403)
    expect(forbidden.body).toMatchObject({ code: 'FORBIDDEN' })

    logs.error.mockClear()
    const boom = await call(app, '/boom', bearer(await signer.sign({})))
    expect(boom.getStatus()).toBe(500)
    expect(boom.body).toMatchObject({ code: 'INTERNAL' })
    expect(boom.getHeader('Cache-Control')).toBe('no-store')
    expect(logs.error).toHaveBeenCalledTimes(1)

    expect((await call(app, '/aud', bearer(await signer.sign({ aud: 'billing' })))).getStatus()).toBe(200)
    expect((await call(app, '/aud', bearer(await signer.sign({ aud: 'other' })))).getStatus()).toBe(401)
  })

  test('unguarded routes and 404 are untouched', async () => {
    expect((await call(app, '/open', bearer('garbage'))).body).toEqual({ jwt: null })
    const missing = await call(app, '/nope')
    expect(missing.getStatus()).toBe(404)
    expect(missing.body).toMatchObject({ code: 'ROUTE_NOT_FOUND' })
  })

  test('a guarded OPTIONS route is enforced even for a CORS preflight', async () => {
    // Preflight is the CORS plugin's job; an explicit `.jwt()` on an OPTIONS route always applies.
    expect((await call(app, '/cors', { 'access-control-request-method': 'GET' }, 'OPTIONS')).getStatus()).toBe(401)
    expect((await call(app, '/cors', {}, 'OPTIONS')).getStatus()).toBe(401)
    expect((await call(app, '/cors', bearer(await signer.sign({})), 'OPTIONS')).getStatus()).toBe(200)
  })

  test('one or more spaces after Bearer (RFC 6750 §2.1)', async () => {
    const token = await signer.sign({ sub: 'sp' })
    expect((await call(app, '/me', { authorization: `Bearer   ${token}` })).body).toEqual({ sub: 'sp' })
  })

  test('a token issued for another audience is rejected on routes without audience', async () => {
    expect((await call(app, '/me', bearer(await signer.sign({ aud: 'other-service' })))).getStatus()).toBe(401)
  })
})

describe('transports and failures', () => {
  test('cookie transport, overridable per route', async () => {
    const app = makeApp(
      { secret: SECRET, cookie: 'access_token' },
      echo('/me'),
      new Method({ path: '/header-only' }).jwt({ cookie: false }).handler(({ response }) => response.success({ ok: true }))
    )
    await listen(app)
    const cookie = `theme=dark; access_token=${await signer.sign({ sub: 'c1' })}`
    expect((await call(app, '/me', { cookie })).body).toEqual({ sub: 'c1' })
    expect((await call(app, '/header-only', { cookie })).getStatus()).toBe(401)
  })

  test('JWKS outage answers 503 with Retry-After and without a challenge', async () => {
    const fetch = (async () => new Response('down', { status: 500 })) as unknown as typeof globalThis.fetch
    const app = makeApp({ jwks: 'https://issuer.test/jwks', jwksOptions: { [customFetch]: fetch } }, echo('/me'))
    await listen(app)
    // Any ES256 token: the alg must be in the JWKS allowlist to reach the lookup.
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
    const esToken = await new JWT({ privateKey: pair.privateKey, algorithm: 'ES256' }).sign({ exp: 2 ** 40 })
    const response = await call(app, '/me', bearer(esToken))
    expect(response.getStatus()).toBe(503)
    expect(response.context.header['WWW-Authenticate']).toBeUndefined()
    expect(response.context.header['Retry-After']).toBe('30')
    expect(response.body).toMatchObject({ code: 'JWKS_UNAVAILABLE' })
  })

  test('route verify options extend the plugin defaults; a bad header never falls back to the cookie', async () => {
    const app = makeApp(
      { secret: SECRET, verify: { issuer: 'iss' }, cookie: 'access_token' },
      new Method({ path: '/billing' }).jwt({ verify: { audience: 'billing' } }).handler(({ response }) => response.success({ ok: true }))
    )
    await listen(app)
    const good = await signer.sign({ iss: 'iss', aud: 'billing' })
    expect((await call(app, '/billing', bearer(good))).getStatus()).toBe(200)
    // The plugin's `issuer` still applies on a route that only sets `audience`.
    expect((await call(app, '/billing', bearer(await signer.sign({ iss: 'evil', aud: 'billing' })))).getStatus()).toBe(401)
    expect((await call(app, '/billing', bearer(await signer.sign({ iss: 'iss', aud: 'other' })))).getStatus()).toBe(401)

    const cookie = `access_token=${good}`
    expect((await call(app, '/billing', { cookie })).getStatus()).toBe(200)
    // The header takes precedence: invalid or malformed does not fall back to the valid cookie.
    expect((await call(app, '/billing', { authorization: 'Bearer bad.token.x', cookie })).getStatus()).toBe(401)
    expect((await call(app, '/billing', { authorization: 'Bearer a b', cookie })).getStatus()).toBe(400)
  })

  test('unexpected errors become a generic 500', async () => {
    const app = makeApp({ secret: SECRET, verify: { isRevoked: () => { throw new Error('store offline') } } }, echo('/me'))
    await listen(app)
    logs.error.mockClear()
    const response = await call(app, '/me', bearer(await signer.sign({})))
    expect(response.getStatus()).toBe(500)
    expect(response.body).toMatchObject({ code: 'INTERNAL' })
    expect(JSON.stringify(response.body)).not.toContain('store offline')
    expect(logs.error).toHaveBeenCalledTimes(1)
  })
})
