import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { kfg } from '@asterflow/kfg'
import { c } from 'kfg'
import type { ServerResponse } from 'node:http'
import { z } from 'zod'
import { z as z4 } from 'zod4'
import { AsterFlow, Logger } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { AsterRequest, Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { Plugin } from '../packages/plugin/src/index'
import { Method, RouteInspector, type AnyRouter } from '../packages/router/src/index'
import {
  CookieError,
  CookieSigner,
  CookieState,
  cookiePlugin,
  type CookieConfig
} from '../plugins/cookie/src/index'
import defaultExport from '../plugins/cookie/src/index'
import * as cookieModule from '../plugins/cookie/src/index'
import { CookieRequest } from '../plugins/cookie/src/controllers/CookieRequest'
import { CookieResponse } from '../plugins/cookie/src/controllers/CookieResponse'
import { CookieStore } from '../plugins/cookie/src/controllers/CookieStore'

const SECRET = 'a-primary-secret-with-at-least-32-bytes!'
const OLD_SECRET = 'an-older-secret-with-at-least-32-bytes!!'
const driver = new Adapter({ runtime: Runtime.Node, listen: () => {} })

type App = ReturnType<typeof makeApp>
type Handler = (args: { request: InstanceType<typeof AsterRequest>, response: AsterResponse }) => AsterResponse

function makeApp(config?: Partial<CookieConfig>, ...routes: AnyRouter[]) {
  const app = new AsterFlow({ driver }).use(cookiePlugin, config)
  for (const route of routes) app.controller(route)
  return app
}

const listen = (app: App) => Reflect.apply(app.listen, app, [{}]) as Promise<void>

function makeRequest(app: App, path: string, cookie?: string, headers?: () => Record<string, string>) {
  const raw = new globalThis.Request(`http://local${path}`, cookie === undefined ? {} : { headers: { cookie } })
  const getHeaders = headers ?? (() => Object.fromEntries(raw.headers) as Record<string, string>)
  return new (app.classes.get(Request))(raw as never, {
    getBody: () => undefined,
    getHeaders,
    getMethod: () => raw.method,
    getTarget: () => new URL(raw.url).pathname
  })
}

async function call(app: App, path: string, cookie?: string, headers?: () => Record<string, string>) {
  const response = await app.driver.dispatch(makeRequest(app, path, cookie, headers) as never, (r) => r)
  return response as AsterResponse
}

const NOW = Date.UTC(2029, 5, 1)
afterEach(() => {
  setSystemTime()
})

const route = (path: string, fn: Handler) => new Method({ path }).handler(fn as never)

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

describe('plugin shape', () => {
  test('default export, decorations and route extension runtime', () => {
    expect(defaultExport).toBe(cookiePlugin)
    expect(cookiePlugin.name).toBe('cookie')
    // Single source of the name: `CookieState.for` depends on it.
    expect(cookiePlugin.name).toBe(CookieState.PLUGIN_NAME)
    expect(cookiePlugin.mixins).toEqual([CookieRequest, CookieResponse])

    const schema = z.object({ a: z.string() })
    const plain = new Method({ path: '/x' }).cookies(schema)
    expect(RouteInspector.inspect(plain).extensions.cookies).toEqual({ schema, signed: [] })
    const signed = new Method({ path: '/y' }).cookies(schema, { signed: ['a'] })
    expect(RouteInspector.inspect(signed).extensions.cookies?.signed).toEqual(['a'])
  })
})

describe('lifecycle', () => {
  test('invalid secrets reject listen()', async () => {
    const app = makeApp({ secrets: '' })
    await expect(listen(app)).rejects.toBeInstanceOf(CookieError)
    await expect(listen(makeApp({ secrets: [] }))).rejects.toMatchObject({ code: 'SECRET_MISSING' })
  })

  test('short secrets reject listen(); allowWeakSecrets accepts them with a warning', async () => {
    logs.warn.mockClear()
    await listen(makeApp({ secrets: [SECRET] }))
    expect(logs.warn).not.toHaveBeenCalled()
    await expect(listen(makeApp({ secrets: [SECRET, 'short'] }))).rejects.toMatchObject({ code: 'SECRET_TOO_SHORT' })
    expect(logs.warn).not.toHaveBeenCalled()
    await listen(makeApp({ secrets: [SECRET, 'short'], allowWeakSecrets: true }))
    expect(logs.warn).toHaveBeenCalledTimes(1)
    expect(String(logs.warn.mock.calls[0]?.[0])).toContain('allowWeakSecrets')
  })

  test('state is bound to the app classes and merges defaults', async () => {
    const app = makeApp({ secrets: SECRET, defaults: { secure: true } })
    await listen(app)
    const state = CookieState.of(new (app.classes.get(AsterResponse))())
    expect(state?.defaults).toEqual({ path: '/', httpOnly: true, sameSite: 'lax', secure: true })
    expect(state?.signer?.size).toBe(1)
    expect(CookieState.signer(makeRequest(app, '/'))).toBe(state!.signer!)
    expect(CookieState.of(makeRequest(app, '/'))).toBe(state)
    expect(CookieState.of(new AsterResponse())).toBeUndefined()
    expect(Object.isFrozen(state)).toBe(true)
  })

  test('install ignores undefined defaults and binds every prototype', () => {
    class A {}
    class B {}
    const state = CookieStore.install({ defaults: { path: undefined, httpOnly: undefined, secure: true } }, A.prototype, B.prototype)
    expect(state.signer).toBeUndefined()
    expect(state.defaults).toEqual({ path: '/', httpOnly: true, sameSite: 'lax', secure: true })
    expect(CookieState.of(new A())).toBe(state)
    expect(CookieState.of(new B())).toBe(state)
    // Subclasses inherit the state: the lookup walks the whole prototype chain.
    class C extends A {}
    class D extends C {}
    expect(CookieState.of(new C())).toBe(state)
    expect(CookieState.of(new D())).toBe(state)
    expect(CookieState.of(Object.create(null))).toBeUndefined()
  })

  test('the writable state is internal: not exported and never rebound', async () => {
    // The package only exposes reading; `install` lives in the internal CookieStore.
    expect('install' in CookieState).toBe(false)
    expect('CookieStore' in cookieModule).toBe(false)
    const app = makeApp({ secrets: SECRET })
    await listen(app)
    const proto = app.classes.get(AsterRequest).prototype
    const before = CookieState.of(makeRequest(app, '/'))
    let code: string | undefined
    try {
      CookieStore.install({ secrets: 'attacker-secret' }, proto)
    } catch (error) {
      code = (error as CookieError).code
    }
    expect(code).toBe('STATE_BOUND')
    expect(CookieState.of(makeRequest(app, '/'))).toBe(before)
  })

  test('a route with signed cookies on an app without secrets rejects listen()', async () => {
    const signedRoute = new Method({ path: '/me' }).cookies(z.object({ s: z.string() }), { signed: ['s'] }).handler(({ response }) => response.success({}))
    const app = makeApp({}, route('/plain', ({ response }) => response.success({})), signedRoute)
    await expect(listen(app)).rejects.toMatchObject({ name: 'CookieError', code: 'SECRET_MISSING', message: expect.stringContaining('"/me"') })
    const unsignedOnly = makeApp({}, new Method({ path: '/u' }).cookies(z.object({ s: z.string() })).handler(({ response }) => response.success({})))
    await expect(listen(unsignedOnly)).resolves.toBeUndefined()
  })

  test('two apps keep their own secrets', async () => {
    const a = makeApp({ secrets: SECRET }, route('/s', ({ response }) => response.signedCookie!('s', 'v').success({})))
    const b = makeApp({ secrets: OLD_SECRET }, route('/s', ({ response }) => response.signedCookie!('s', 'v').success({})))
    await listen(a)
    await listen(b)
    const lineA = (await call(a, '/s')).toResponse().headers.getSetCookie()[0]!
    const lineB = (await call(b, '/s')).toResponse().headers.getSetCookie()[0]!
    expect(lineA).not.toBe(lineB)
    const valueA = decodeURIComponent(lineA.split(';')[0]!.slice(2))
    expect(new CookieSigner(SECRET).verify('s', valueA)).toBe('v')
    expect(new CookieSigner(OLD_SECRET).verify('s', valueA)).toBeUndefined()
  })
})

describe('request mixin', () => {
  test('parses lazily and caches', async () => {
    const app = makeApp({ secrets: SECRET })
    await listen(app)
    const request = makeRequest(app, '/', 'a=1; b=hello%20world')
    const spy = spyOn(request, 'getHeaders')
    expect(spy).not.toHaveBeenCalled()
    expect(request.cookies).toEqual({ a: '1', b: 'hello world' })
    expect(request.cookies).toBe(request.cookies)
    expect(request.getCookie!('b')).toBe('hello world')
    expect(request.getCookie!('zz')).toBeUndefined()
    expect(spy).toHaveBeenCalledTimes(1)
    expect(Object.getOwnPropertyDescriptor(request, 'cookies')?.writable).toBe(true)
  })

  test('assignment and extend() go through the setter; getCookie keeps reading the header', async () => {
    const app = makeApp()
    await listen(app)
    const request = makeRequest(app, '/', 'a=1')
    request.cookies = { a: 'override' }
    expect(request.cookies).toEqual({ a: 'override' })
    expect(request.getCookie!('a')).toBe('1')
    const other = makeRequest(app, '/', 'a=1')
    expect(() => other.extend({ cookies: { x: 'y' } })).not.toThrow()
    expect(other.cookies).toEqual({ x: 'y' })
    expect(other.getCookie!('x')).toBeUndefined()
    expect(other.getCookie!('a')).toBe('1')
  })

  test('writing to request.cookies cannot change what the helpers read', async () => {
    const app = makeApp()
    await listen(app)
    const request = makeRequest(app, '/', 'a=1')
    expect(Object.isFrozen(request.cookies)).toBe(true)
    expect(() => {
      (request.cookies as Record<string, string>).a = 'mut'
    }).toThrow(TypeError)
    expect(request.getCookie!('a')).toBe('1')
    expect(request.cookies!.a).toBe('1')
  })

  test('Node-style headers: joined duplicates, missing and array values', async () => {
    const app = makeApp()
    await listen(app)
    // Node joins duplicate `Cookie` headers with `; `.
    expect({ ...makeRequest(app, '/', undefined, () => ({ cookie: 'a=1; b=2' })).cookies }).toEqual({ a: '1', b: '2' })
    expect({ ...makeRequest(app, '/', undefined, () => ({})).cookies }).toEqual({})
    expect({ ...makeRequest(app, '/', undefined, () => ({ cookie: ['a=1', 'b=2'] as never })).cookies }).toEqual({ a: '1', b: '2' })
  })

  test('unsignCookie reports rotation and caches per request', async () => {
    const app = makeApp({ secrets: [SECRET, OLD_SECRET] })
    await listen(app)
    const current = new CookieSigner(SECRET).sign('a', '1')
    const old = new CookieSigner(OLD_SECRET).sign('b', '2')
    const request = makeRequest(app, '/', `a=${encodeURIComponent(current)}; b=${encodeURIComponent(old)}`)
    expect(request.unsignCookie!('a')).toEqual({ value: '1', rotated: false })
    expect(request.isCookieRotated!('a')).toBe(false)
    expect(request.isCookieRotated!('b')).toBe(true)
    expect(request.isCookieRotated!('missing')).toBe(false)
    expect(request.unsignCookie!('b')).toBe(request.unsignCookie!('b'))
    // Frozen cached result: mutating it does not change what getSignedCookie/isCookieRotated see.
    const cached = request.unsignCookie!('b')!
    expect(Object.isFrozen(cached)).toBe(true)
    expect(() => {
      (cached as { value: string }).value = 'mut'
    }).toThrow(TypeError)
    expect(request.getSignedCookie!('b')).toBe('2')
  })

  test('getSignedCookie verifies, rejects tampering and needs secrets', async () => {
    const app = makeApp({ secrets: [SECRET, OLD_SECRET] })
    await listen(app)
    const good = new CookieSigner(OLD_SECRET).sign('s', 'id 1')
    const request = makeRequest(app, '/', `s=${encodeURIComponent(good)}; t=${encodeURIComponent(`x${good}`)}`)
    expect(request.getSignedCookie!('s')).toBe('id 1')
    expect(request.getSignedCookie!('t')).toBeUndefined()
    expect(request.getSignedCookie!('missing')).toBeUndefined()

    const noSecrets = makeApp()
    await listen(noSecrets)
    expect(() => makeRequest(noSecrets, '/', 's=1').getSignedCookie!('s')).toThrow(expect.objectContaining({ code: 'SECRET_MISSING' }))
    // The signer is resolved before reading the header: a misconfigured app fails even without the cookie.
    expect(() => makeRequest(noSecrets, '/').getSignedCookie!('s')).toThrow(expect.objectContaining({ code: 'SECRET_MISSING' }))
    expect(() => makeRequest(noSecrets, '/').isCookieRotated!('s')).toThrow(expect.objectContaining({ code: 'SECRET_MISSING' }))
    expect(() => makeRequest(noSecrets, '/').unsignCookie!('s')).toThrow(expect.objectContaining({ code: 'SECRET_MISSING' }))
  })

  test('objects created outside an app still parse cookies', () => {
    const { Compiled } = { Compiled: class extends AsterRequest {} }
    Object.defineProperties(Compiled.prototype, Object.getOwnPropertyDescriptors(CookieRequest.prototype))
    const request = new Compiled({} as never, {
      getBody: () => undefined,
      getHeaders: () => ({ cookie: 'a=1' }),
      getMethod: () => 'GET',
      getTarget: () => '/'
    }) as unknown as CookieRequest
    expect(request.getCookie('a')).toBe('1')
    expect(() => request.getSignedCookie('a')).toThrow(CookieError)
  })
})

describe('response mixin', () => {
  test('explicit undefined options keep the defaults', async () => {
    const app = makeApp({}, route('/u', ({ response }) => response.cookie!('p', '1', { path: undefined, httpOnly: undefined }).success({})))
    await listen(app)
    expect((await call(app, '/u')).toResponse().headers.getSetCookie()).toEqual(['p=1; Path=/; HttpOnly; SameSite=Lax'])
  })

  test('the same name in different scopes sends one line per scope', async () => {
    const app = makeApp({}, route('/logout', ({ response }) => response
      .clearCookie!('a')
      .clearCookie!('a', { path: '/app' })
      .clearCookie!('a', { domain: '.example.com' })
      .clearCookie!('a', { domain: 'EXAMPLE.com' })
      .cookie!('a', 'x', { path: '/app' })
      .success({})))
    await listen(app)
    const response = await call(app, '/logout')
    expect(response.context.cookies).toEqual({})
    expect(response.toResponse().headers.getSetCookie()).toEqual([
      'a=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax',
      'a=; Max-Age=0; Domain=EXAMPLE.com; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax',
      'a=x; Path=/app; HttpOnly; SameSite=Lax'
    ])
  })

  test('core setCookie lines are kept next to the plugin lines', async () => {
    const app = makeApp({}, route('/mix', ({ response }) => response.setCookie('core', 'v').cookie!('plugin', 'v').success({})))
    await listen(app)
    const response = await call(app, '/mix')
    expect(response.context.cookies).toEqual({ core: 'v' })
    expect(response.toResponse().headers.getSetCookie()).toEqual(['core=v', 'plugin=v; Path=/; HttpOnly; SameSite=Lax'])
  })

  test('plugin lines coexist with core appendCookie lines; a replaced scope leaves the others intact', async () => {
    const app = makeApp({}, route('/mix', ({ response }) => response
      .cookie!('a', '1')
      .appendCookie('core=1; Path=/')
      .cookie!('a', '2')
      .setCookieLine!('raw', 'raw=x; Path=/p', { path: '/p' })
      .success({})))
    await listen(app)
    const response = await call(app, '/mix')
    expect(response.toResponse().headers.getSetCookie()).toEqual(['core=1; Path=/', 'a=2; Path=/; HttpOnly; SameSite=Lax', 'raw=x; Path=/p'])
    expect(response.getSetCookies!()).toEqual(['a=2; Path=/; HttpOnly; SameSite=Lax', 'raw=x; Path=/p'])
    // A line removed by `removeHeader` disappears from `getSetCookies` and does not come back on a new write of the same scope.
    response.removeHeader('Set-Cookie')
    expect(response.getSetCookies!()).toEqual([])
    response.setCookieLine!('raw', 'raw=y; Path=/p', { path: '/p' })
    response.setCookieLine!('noscope', 'noscope=1')
    expect(response.getHeaderLines('Set-Cookie')).toEqual(['raw=y; Path=/p', 'noscope=1'])
  })

  test('scope path: missing, empty or relative paths share the default-path scope; "/" is distinct', async () => {
    const app = makeApp({}, route('/path', ({ response }) => response
      .setCookieLine!('r', 'r=1', { path: 'rel' })
      .setCookieLine!('r', 'r=2', { path: '' })
      .setCookieLine!('r', 'r=3')
      .setCookieLine!('r', 'r=4; Path=/', { path: '/' })
      .success({})))
    await listen(app)
    const response = await call(app, '/path')
    expect(response.toResponse().headers.getSetCookie()).toEqual(['r=3', 'r=4; Path=/'])
    expect(response.getSetCookies!()).toEqual(['r=3', 'r=4; Path=/'])
  })

  test('per-request state lives in request.locals.cookie', async () => {
    const app = makeApp({ secrets: SECRET })
    await listen(app)
    const request = makeRequest(app, '/', 'a=1')
    expect(request.locals.cookie).toBeUndefined()
    expect(request.getCookie!('a')).toBe('1')
    expect(request.locals.cookie?.raw).toEqual({ a: '1' })
    expect(request.getSignedCookie!('a')).toBeUndefined()
    expect(request.locals.cookie?.unsigned?.has('a')).toBe(true)
  })

  test('CookieState.for(app) shares the app state with other plugins, in any hook order', async () => {
    const plain = new AsterFlow({ driver })
    expect(CookieState.for(plain)).toBeUndefined()
    let early: ReturnType<typeof CookieState.for>
    // Plugin registered before cookie: resolves the state before cookie's hook, which reuses the same one.
    const reader = Plugin.create({ name: 'reader' }).on('beforeInitialize', ({ instance }) => {
      early = CookieState.for(instance)
    })
    const app = new AsterFlow({ driver }).use(reader).use(cookiePlugin, { secrets: SECRET, defaults: { secure: true } })
    await listen(app)
    expect(early!).toBe(CookieState.of(makeRequest(app, '/'))!)
    expect(early!.signer?.size).toBe(1)
    expect(early!.defaults.secure).toBe(true)
    expect(CookieState.for(app)).toBe(early!)
  })

  test('CookieState.for rejects a context that is not a CookieConfig', () => {
    const classes = new AsterFlow({ driver }).classes
    for (const bad of [{ secrets: 5 }, { defaults: null }, { defaults: 'x' }]) {
      expect(CookieState.for({ classes, plugin: () => bad })).toBeUndefined()
    }
  })

  test('core headerLines keeps the [name, value] tuple shape setCookieLine relies on', async () => {
    // Coupled to the core's protected field: fails loudly if the format changes.
    let lines: unknown
    const app = makeApp({}, route('/h', ({ response }) => {
      response.cookie!('a', '1')
      lines = Reflect.get(response, 'headerLines')
      return response.success({})
    }))
    await listen(app)
    await call(app, '/h')
    expect(Array.isArray(lines)).toBe(true)
    expect(lines).toContainEqual(['Set-Cookie', 'a=1; Path=/; HttpOnly; SameSite=Lax'])
  })

  test('cookie applies defaults, per-call options win, last write wins', async () => {
    const app = makeApp({ secrets: SECRET }, route('/c', ({ response }) => response
      .cookie!('a', 'b c')
      .cookie!('open', '1', { httpOnly: false, maxAge: 60 })
      .cookie!('dup', 'first')
      .cookie!('dup', 'second')
      .success({ ok: true })))
    await listen(app)
    const response = await call(app, '/c')
    expect(response.getStatus()).toBe(200)
    expect(response.toResponse().headers.getSetCookie()).toEqual([
      'a=b%20c; Path=/; HttpOnly; SameSite=Lax',
      'open=1; Max-Age=60; Path=/; SameSite=Lax',
      'dup=second; Path=/; HttpOnly; SameSite=Lax'
    ])
  })

  test('signedCookie and clearCookie', async () => {
    const app = makeApp({ secrets: SECRET }, route('/s', ({ response }) => response
      .signedCookie!('session', 'user:1', { secure: true })
      .clearCookie!('old', { path: '/admin', domain: 'example.com' })
      .success({})))
    await listen(app)
    const [session, old] = (await call(app, '/s')).toResponse().headers.getSetCookie()
    expect(session).toMatch(/^session=user%3A1\.[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax$/)
    expect(new CookieSigner(SECRET).verify('session', decodeURIComponent(session!.split(';')[0]!.slice(8)))).toBe('user:1')
    expect(old).toBe('old=; Max-Age=0; Domain=example.com; Path=/admin; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax')
  })

  test('clearCookie replaces an earlier cookie of the same name', async () => {
    const app = makeApp({}, route('/x', ({ response }) => response.cookie!('a', '1').clearCookie!('a').success({})))
    await listen(app)
    const lines = (await call(app, '/x')).toResponse().headers.getSetCookie()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toStartWith('a=; Max-Age=0')
  })

  test('signedCookie without secrets surfaces as a 500 from the handler', async () => {
    logs.error.mockClear()
    const app = makeApp({}, route('/s', ({ response }) => response.signedCookie!('a', 'b').success({})))
    await listen(app)
    const response = await call(app, '/s')
    expect(response.getStatus()).toBe(500)
    expect(response.body).toMatchObject({ error: 'INTERNAL_SERVER_ERROR' })
    expect(logs.error).toHaveBeenCalledTimes(1)
    expect(logs.error.mock.calls[0]?.[1]).toMatchObject({ name: 'CookieError', code: 'SECRET_MISSING' })
  })

  test('signedCookie with maxAge/expires enforces the same lifetime server-side', async () => {
    setSystemTime(new Date(NOW))
    const app = makeApp({ secrets: SECRET }, route('/s', ({ response }) => response
      .signedCookie!('a', 'v', { maxAge: 60 })
      .signedCookie!('b', 'v', { expires: new Date(NOW + 30_000) })
      .signedCookie!('c', 'v', { maxAge: 10 ** 9 })
      .success({})))
    await listen(app)
    const [a, b, c] = (await call(app, '/s')).toResponse().headers.getSetCookie()
    const value = (line: string | undefined) => decodeURIComponent(line!.split(';')[0]!.split('=')[1]!)
    const signer = new CookieSigner(SECRET)
    expect(signer.unsign('a', value(a))?.expiresAt).toEqual(new Date(NOW + 60_000))
    expect(signer.unsign('b', value(b))?.expiresAt).toEqual(new Date(NOW + 30_000))
    expect(signer.unsign('c', value(c))?.expiresAt).toEqual(new Date(NOW + 34_560_000_000))
    expect(c).toContain('Max-Age=34560000')
    setSystemTime(new Date(NOW + 60_000))
    expect(signer.verify('a', value(a))).toBeUndefined()
  })

  test('signedCookie over 4096 bytes after signing answers 500', async () => {
    logs.error.mockClear()
    const app = makeApp({ secrets: SECRET }, route('/big', ({ response }) => response.signedCookie!('a', 'x'.repeat(4060)).success({})))
    await listen(app)
    const response = await call(app, '/big')
    expect(response.getStatus()).toBe(500)
    expect(logs.error.mock.calls[0]?.[1]).toMatchObject({ code: 'TOO_LARGE' })
  })

  test('toServerResponse sends every Set-Cookie', async () => {
    const app = makeApp({}, route('/c', ({ response }) => response.cookie!('a', '1').cookie!('b', '2').success({})))
    await listen(app)
    const response = await call(app, '/c')
    let headers: Record<string, unknown> = {}
    response.toServerResponse({ writeHead: (_: number, h: Record<string, unknown>) => { headers = h }, end: () => {} } as unknown as ServerResponse)
    expect(headers['set-cookie']).toEqual(['a=1; Path=/; HttpOnly; SameSite=Lax', 'b=2; Path=/; HttpOnly; SameSite=Lax'])
  })

  test('works without app state using the built-in defaults', () => {
    class Plain extends AsterResponse {}
    Object.defineProperties(Plain.prototype, Object.getOwnPropertyDescriptors(CookieResponse.prototype))
    const response = new Plain() as unknown as CookieResponse
    expect(response.getSetCookies()).toEqual([])
    response.cookie('a', '1')
    expect(response.context.cookies).toEqual({})
    expect(response.getSetCookies()).toEqual(['a=1; Path=/; HttpOnly; SameSite=Lax'])
    expect(() => response.signedCookie('a', '1')).toThrow(expect.objectContaining({ code: 'SECRET_MISSING' }))
    const live = { value: '1', rotated: true, expiresAt: new Date(Date.now() + 60_000) }
    expect(() => response.resignCookie('a', live)).toThrow(expect.objectContaining({ code: 'SECRET_MISSING' }))
  })

  test('signedCookie embeds a maxAge from the plugin defaults; a lifetime that is over clears the cookie', async () => {
    setSystemTime(new Date(NOW))
    const app = makeApp({ secrets: SECRET, defaults: { maxAge: 60 } }, route('/d', ({ response }) => response
      .signedCookie!('s', 'v')
      .signedCookie!('z', 'v', { maxAge: 0 })
      .signedCookie!('n', 'v', { maxAge: -5 })
      .success({})))
    await listen(app)
    const [s, z, n] = (await call(app, '/d')).toResponse().headers.getSetCookie()
    const value = (line: string | undefined) => decodeURIComponent(line!.split(';')[0]!.split('=')[1]!)
    const signer = new CookieSigner(SECRET)
    expect(s).toContain('Max-Age=60')
    expect(signer.unsign('s', value(s))).toEqual({ value: 'v', rotated: false, expiresAt: new Date(NOW + 60_000) })
    expect(z).toBe('z=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax')
    expect(n).toBe('n=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax')
  })

  test('signedCookie with an elapsed expires clears the cookie', async () => {
    setSystemTime(new Date(NOW))
    const expires = new Date(NOW - 1)
    const app = makeApp({ secrets: SECRET }, route('/e', ({ response }) => response.signedCookie!('e', 'v', { expires }).success({})))
    await listen(app)
    expect((await call(app, '/e')).toResponse().headers.getSetCookie()).toEqual([`e=; Path=/; Expires=${expires.toUTCString()}; HttpOnly; SameSite=Lax`])
  })

  test('signedCookie never signs without an expiry when expires passes during the call', async () => {
    const app = makeApp({ secrets: SECRET }, route('/e', ({ response }) => {
      let now = NOW - 1
      const clock = spyOn(Date, 'now').mockImplementation(() => now++)
      try {
        return response.signedCookie!('e', 'v', { expires: new Date(NOW) }).success({})
      } finally {
        clock.mockRestore()
      }
    }))
    await listen(app)
    const [line] = (await call(app, '/e')).toResponse().headers.getSetCookie()
    const signed = decodeURIComponent(/^e=([^;]*)/.exec(line!)![1]!)
    setSystemTime(new Date(NOW + 60_000))
    expect(new CookieSigner(SECRET).unsign('e', signed)).toBeUndefined()
  })

  test('resignCookie keeps the original expiry after rotation', async () => {
    setSystemTime(new Date(NOW))
    const old = new CookieSigner(OLD_SECRET).sign('session', 'u1', { maxAge: 60 })
    const app = makeApp({ secrets: [SECRET, OLD_SECRET], defaults: { maxAge: 3600 } }, route('/rotate', ({ request, response }) => {
      const result = request.unsignCookie!('session')
      if (result?.rotated) response.resignCookie!('session', result)
      return response.success({})
    }))
    await listen(app)
    // 10.5 s later: the remaining validity (49.5 s) is kept, neither reset nor lost.
    setSystemTime(new Date(NOW + 10_500))
    const [line] = (await call(app, '/rotate', `session=${encodeURIComponent(old)}`)).toResponse().headers.getSetCookie()
    const reissued = decodeURIComponent(line!.split(';')[0]!.slice('session='.length))
    const result = new CookieSigner(SECRET).unsign('session', reissued)
    expect(result).toEqual({ value: 'u1', rotated: false, expiresAt: new Date(NOW + 60_000) })
    expect(new CookieSigner(OLD_SECRET).unsign('session', reissued)).toBeUndefined()
    expect(line).toBe(`session=${encodeURIComponent(reissued)}; Path=/; Expires=${new Date(NOW + 60_000).toUTCString()}; HttpOnly; SameSite=Lax`)
    setSystemTime(new Date(NOW + 60_000))
    expect(new CookieSigner(SECRET).unsign('session', reissued)).toBeUndefined()
  })

  test('resignCookie without expiresAt signs like signedCookie; an elapsed expiresAt clears', async () => {
    setSystemTime(new Date(NOW))
    const app = makeApp({ secrets: SECRET }, route('/r', ({ response }) => response
      .resignCookie!('plain', { value: 'p', rotated: true }, { secure: true })
      .resignCookie!('gone', { value: 'g', rotated: true, expiresAt: new Date(NOW) }, { path: '/app' })
      .success({})))
    await listen(app)
    const [plain, gone] = (await call(app, '/r')).toResponse().headers.getSetCookie()
    expect(new CookieSigner(SECRET).unsign('plain', decodeURIComponent(plain!.split(';')[0]!.slice(6)))).toEqual({ value: 'p', rotated: false })
    expect(plain).toEndWith('; Path=/; HttpOnly; Secure; SameSite=Lax')
    expect(gone).toBe('gone=; Max-Age=0; Path=/app; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax')
  })
})

describe('route extension .cookies(schema)', () => {
  const schema = z.object({ session: z.string().min(1), n: z.coerce.number().default(0) })
  const seen: unknown[] = []
  const typed = new Method({ path: '/me' })
    .cookies(schema, { signed: ['session'] })
    .handler(({ request, response }) => {
      seen.push(request.cookies)
      return response.success({ session: request.cookies.session, n: request.cookies.n })
    })
  const signer = new CookieSigner(SECRET)

  test('valid signed cookie reaches the handler parsed and coerced', async () => {
    const app = makeApp({ secrets: SECRET }, typed)
    await listen(app)
    const response = await call(app, '/me', `session=${encodeURIComponent(signer.sign('session', 'abc'))}; n=5; extra=1`)
    expect(response.getStatus()).toBe(200)
    expect(response.body).toEqual({ session: 'abc', n: 5 })
  })

  test('tampered or unsigned cookie fails with 422 and the handler is not called', async () => {
    const app = makeApp({ secrets: SECRET }, typed)
    await listen(app)
    seen.length = 0
    logs.debug.mockClear()
    for (const cookie of ['session=abc', `session=x${signer.sign('session', 'abc')}`, undefined]) {
      const response = await call(app, '/me', cookie)
      expect(response.getStatus()).toBe(422)
      expect(response.body).toMatchObject({ error: 'VALIDATION_ERROR', code: 'COOKIE_VALIDATION_FAILED', message: 'Invalid cookies' })
      // The invalid signed cookie is removed before the schema: the issue is "missing", not the raw value.
      expect(response.body).toMatchObject({ details: { issues: [{ path: ['session'], code: 'invalid_type' }] } })
    }
    expect(seen).toEqual([])
    expect(logs.debug.mock.calls.some(([message]: unknown[]) => String(message).includes('invalid signature'))).toBe(true)
  })

  test('the route check and the handler share one cached HMAC per cookie', async () => {
    let seenInHandler: unknown
    const app = makeApp({ secrets: SECRET }, new Method({ path: '/c' })
      .cookies(z.object({ session: z.string() }), { signed: ['session'] })
      .handler(({ request, response }) => {
        seenInHandler = [request.getSignedCookie!('session'), request.unsignCookie!('session'), request.isCookieRotated!('session')]
        return response.success({})
      }))
    await listen(app)
    const cookie = `session=${encodeURIComponent(signer.sign('session', 'u1'))}`
    const spy = spyOn(CookieSigner.prototype, 'unsign')
    try {
      expect((await call(app, '/c', cookie)).getStatus()).toBe(200)
      expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
    }
    expect(seenInHandler).toEqual(['u1', { value: 'u1', rotated: false }, false])
  })

  test('signed and plain cookies stay readable through the helpers on a schema route', async () => {
    let helpers: unknown
    const app = makeApp({ secrets: SECRET }, new Method({ path: '/h' })
      .cookies(z.object({ session: z.string() }), { signed: ['session'] })
      .handler(({ request, response }) => {
        helpers = {
          cookies: { ...request.cookies },
          signed: request.getSignedCookie!('session'),
          theme: request.getCookie!('theme'),
          raw: request.getCookie!('session'),
          rotated: request.isCookieRotated!('session')
        }
        return response.success({})
      }))
    await listen(app)
    const signed = signer.sign('session', 'u1')
    expect((await call(app, '/h', `session=${encodeURIComponent(signed)}; theme=dark`)).getStatus()).toBe(200)
    expect(helpers).toEqual({ cookies: { session: 'u1' }, signed: 'u1', theme: 'dark', raw: signed, rotated: false })
  })

  test('a cookie signed with an old secret passes and is flagged as rotated', async () => {
    const rotated: boolean[] = []
    const app = makeApp({ secrets: [SECRET, OLD_SECRET] }, typed, new Method({ path: '/r' })
      .cookies(schema, { signed: ['session'] })
      .handler(({ request, response }) => {
        rotated.push(request.isCookieRotated!('session'))
        return response.success({})
      }))
    await listen(app)
    const old = `session=${encodeURIComponent(new CookieSigner(OLD_SECRET).sign('session', 'abc'))}`
    const response = await call(app, '/me', old)
    expect(response.getStatus()).toBe(200)
    expect(response.body).toEqual({ session: 'abc', n: 0 })
    await call(app, '/r', old)
    await call(app, '/r', `session=${encodeURIComponent(signer.sign('session', 'abc'))}`)
    expect(rotated).toEqual([true, false])
  })

  test('an expired signed cookie is discarded before validation', async () => {
    setSystemTime(new Date(NOW))
    const app = makeApp({ secrets: SECRET }, typed)
    await listen(app)
    const cookie = `session=${encodeURIComponent(signer.sign('session', 'abc', { maxAge: 60 }))}`
    expect((await call(app, '/me', cookie)).getStatus()).toBe(200)
    setSystemTime(new Date(NOW + 60_000))
    expect((await call(app, '/me', cookie)).getStatus()).toBe(422)
  })

  test('the 422 body and the logs never echo cookie values', async () => {
    logs.debug.mockClear()
    logs.warn.mockClear()
    logs.error.mockClear()
    const tampered = `${signer.sign('session', 'TAMPEREDVALUE')}x`
    const app = makeApp({ secrets: SECRET }, typed, new Method({ path: '/enum' })
      .cookies(z.object({ theme: z.enum(['dark', 'light']) }))
      .handler(({ response }) => response.success({})))
    await listen(app)
    const response = await call(app, '/me', `session=${encodeURIComponent(tampered)}`)
    expect(response.getStatus()).toBe(422)
    const enumResponse = await call(app, '/enum', 'theme=SECRETVALUE')
    expect(enumResponse.getStatus()).toBe(422)
    expect(enumResponse.body).toEqual({
      error: 'VALIDATION_ERROR',
      code: 'COOKIE_VALIDATION_FAILED',
      message: 'Invalid cookies',
      details: { issues: [{ path: ['theme'], code: 'invalid_enum_value' }] }
    })
    expect(JSON.stringify(enumResponse.body)).not.toContain('SECRETVALUE')
    expect(JSON.stringify(response.body)).not.toContain('TAMPEREDVALUE')

    const mac = tampered.slice(tampered.lastIndexOf('.') + 1)
    const logged = JSON.stringify([logs.debug.mock.calls, logs.warn.mock.calls, logs.error.mock.calls])
    for (const secret of ['TAMPEREDVALUE', mac, 'SECRETVALUE']) expect(logged).not.toContain(secret)
    expect(logs.debug.mock.calls).toEqual([['Discarded cookie with invalid signature', { Cookie: 'session' }]])
  })

  test('Node-style headers through a schema route', async () => {
    const app = makeApp({ secrets: SECRET }, new Method({ path: '/n' })
      .cookies(z.object({ a: z.string(), b: z.string().optional() }))
      .handler(({ request, response }) => response.success({ ...request.cookies })))
    await listen(app)
    expect((await call(app, '/n', undefined, () => ({ cookie: 'a=1; b=2' }))).body).toEqual({ a: '1', b: '2' })
    expect((await call(app, '/n', undefined, () => ({}))).body).toMatchObject({ details: { issues: [{ path: ['a'], code: 'invalid_type' }] } })
  })

  test('signed cookies on a route added after listen() answer 500', async () => {
    logs.error.mockClear()
    const app = makeApp({})
    await listen(app)
    app.controller(typed)
    const response = await call(app, '/me', 'session=abc')
    expect(response.getStatus()).toBe(500)
    expect(response.body).toMatchObject({ code: 'COOKIE_SECRET_MISSING' })
    expect(logs.error).toHaveBeenCalled()
  })

  test('unmatched routes and routes without the extension are untouched', async () => {
    const app = makeApp({ secrets: SECRET }, typed, route('/plain', ({ request, response }) => {
      return response.success({ own: Object.hasOwn(request, 'cookies') })
    }))
    await listen(app)
    const missing = await call(app, '/nope', 'a=1')
    expect(missing.getStatus()).toBe(404)
    expect(missing.body).toMatchObject({ code: 'ROUTE_NOT_FOUND' })
    expect((await call(app, '/plain', 'a=1')).body).toEqual({ own: false })
  })

  test('anything else than a zod or kfg schema is refused when the route is defined', () => {
    for (const schema of [{ safeParse: () => ({ success: true }) }, {}, null, 'x']) {
      expect(() => new Method({ path: '/bad' }).cookies(schema as never)).toThrow(TypeError)
    }
  })

  test('kfg, zod 3 and zod 4 schemas validate and type the cookies', async () => {
    const app = makeApp({},
      new Method({ path: '/kfg' }).cookies(kfg(c.object({ a: c.string() }))).handler(({ request, response }) => response.success({ a: request.cookies.a })),
      new Method({ path: '/zod3' }).cookies(z.object({ a: z.string() })).handler(({ request, response }) => response.success({ a: request.cookies.a })),
      new Method({ path: '/zod4' }).cookies(z4.object({ a: z4.string() })).handler(({ request, response }) => response.success({ a: request.cookies.a }))
    )
    await listen(app)
    for (const path of ['/kfg', '/zod3', '/zod4']) {
      expect((await call(app, path, 'a=b; other=1')).body).toEqual({ a: 'b' })
      const failed = await call(app, path, 'other=SECRETVALUE')
      expect(failed.getStatus()).toBe(422)
      expect(JSON.stringify(failed.body)).not.toContain('SECRETVALUE')
      const { issues } = (failed.body as { details: { issues: { path: string[], code: string }[] } }).details
      expect(issues).toHaveLength(1)
      expect(Object.keys(issues[0]!).sort()).toEqual(['code', 'path'])
      expect(issues[0]!.path).toEqual(['a'])
      expect(issues[0]!.code).toBeString()
    }
  })
})
