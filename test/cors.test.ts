import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import type { ServerResponse } from 'node:http'
import { z } from 'zod'
import { AsterFlow, Logger, type AnyAsterflow } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Plugin, type AnyPlugin } from '../packages/plugin/src/index'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { Method, RouteInspector, type AnyRouter } from '../packages/router/src/index'
import { CorsRuntime } from '../plugins/cors/src/controllers/CorsRuntime'
import * as cors from '../plugins/cors/src/index'
import defaultExport, { CorsPolicy, corsPlugin, type CorsOptions } from '../plugins/cors/src/index'

// Bun: the tests' `raw` is a web `Request`, exactly the Bun runtime's raw type.
const driver = new Adapter({ runtime: Runtime.Bun, listen: () => {} })

let warn: Mock<Logger['warn']>
let error: Mock<Logger['error']>
let consoleError: Mock<typeof console.error>
beforeEach(() => {
  warn = spyOn(Logger.prototype, 'warn').mockImplementation(() => {})
  error = spyOn(Logger.prototype, 'error').mockImplementation(() => {})
  consoleError = spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  warn.mockRestore()
  error.mockRestore()
  consoleError.mockRestore()
})

const routes = () => [
  new Method({ path: '/hello' }).handler(({ response }) => response.success({ ok: true })),
  new Method({ path: '/put', methods: ['put'] }).handler(({ response }) => response.success({ put: true })),
  new Method({ path: '/vary' }).handler(({ response }) => response.setHeader('vary', 'Accept-Encoding').success({ ok: true })),
  new Method({ path: '/vary-star' }).handler(({ response }) => response.setHeader('Vary', '*').success({ ok: true })),
  new Method({ path: '/boom' }).handler(() => { throw new Error('boom') }),
  new Method({ path: '/valid', methods: ['post'] }).schema(z.object({ name: z.string() })).handler(({ response }) => response.success({ ok: true })),
  new Method({ path: '/only' }).cors({ origin: 'https://only.test' }).handler(({ response }) => response.success({ ok: true })),
  new Method({ path: '/off' }).cors(false).handler(({ response }) => response.success({ ok: true })),
  new Method({ path: '/opts', methods: ['options'] }).handler(({ response }) => response.success({ handled: true })),
  new Method({ path: '/cookie' }).handler(({ response }) => response.setCookie('sid', 'x').setHeader('X-Custom', '1').success({ ok: true })),
  new Method({ path: '/handler-cors' }).handler(({ response }) => response
    .setHeader('access-control-allow-origin', 'https://evil.test')
    .setHeader('Access-Control-Allow-Credentials', 'true')
    .success({ ok: true })),
  new Method({ path: '/handler-cors-off' }).cors(false).handler(({ response }) => response
    .setHeader('access-control-allow-origin', 'https://evil.test')
    .success({ ok: true }))
]

type App = AnyAsterflow
interface AppSetup {
  before?: AnyPlugin[]
  after?: AnyPlugin[]
  extra?: AnyRouter[]
}
function makeApp(options?: Partial<CorsOptions>, { before = [], after = [], extra = [] }: AppSetup = {}): App {
  const app: App = new AsterFlow({ driver })
  for (const plugin of before) app.use(plugin)
  app.use(corsPlugin, options)
  for (const plugin of after) app.use(plugin)
  for (const route of [...routes(), ...extra]) app.controller(route)
  return app
}

const listen = async (app: App) => {
  await Reflect.apply(app.listen, app, [{}])
  return app
}

interface Init { method?: string, headers?: Record<string, string>, body?: string }

/** App driver (per-app copy of the Bun `driver` above, with the mixins). */
const driverOf = (app: App) => app.driver as Adapter<Runtime.Bun>

/** Request built with the app's effective class (with mixins). */
function makeRequest(app: App, path: string, init: Init = {}) {
  const raw = new globalThis.Request(`http://local${path}`, init)
  const RequestClass = app.classes.get(Request)
  return new RequestClass<Runtime.Bun>(raw, {
    getBody: async () => raw.headers.get('content-type') === 'application/json' ? raw.json() : undefined,
    getHeaders: () => Object.fromEntries(raw.headers),
    getMethod: () => raw.method,
    getPathname: () => new URL(raw.url).pathname
  })
}

async function call(app: App, path: string, init: Init = {}) {
  const response = await driverOf(app).dispatch(makeRequest(app, path, init), (r) => r)
  if (!response) throw new Error('dispatch resolved undefined')
  return { response, status: Number(response.getStatus()), header: response.context.header, web: response.toResponse() }
}

/** Sends through the Node/Express transport path (`toServerResponse`) and captures what reaches the socket. */
async function callNode(app: App, path: string, init: Init = {}) {
  const heads: Array<{ status: number, headers: Record<string, unknown> }> = []
  const bodies: unknown[] = []
  const output = {
    writeHead: (status: number, headers: Record<string, unknown>) => { heads.push({ status, headers }) },
    end: (body: unknown) => { bodies.push(body) }
  }
  await driverOf(app).dispatch(makeRequest(app, path, init), (r) => r.toServerResponse(output as unknown as ServerResponse))
  return { head: heads[0]!, body: bodies[0], writes: heads.length }
}

const ORIGIN = { origin: 'https://a.test' }
const ALL_METHODS = 'GET, HEAD, PUT, PATCH, POST, DELETE'
const PREFLIGHT_VARY = 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers'
const preflight = (method = 'PUT', extra: Record<string, string> = {}) => ({
  method: 'OPTIONS',
  headers: { origin: 'https://a.test', 'access-control-request-method': method, ...extra }
})

describe('cors plugin: exports and registration', () => {
  test('default export, decorations and no mixins', () => {
    expect(defaultExport).toBe(corsPlugin)
    expect(corsPlugin.name).toBe('cors')
    expect(corsPlugin.mixins).toEqual([])
    expect(corsPlugin.defaultConfig).toMatchObject({ origin: '*', credentials: false, optionsSuccessStatus: 204 })
    expect(Object.keys(cors)).not.toContain('CorsRuntime')
  })

  test('invalid options fail on listen(); "*" with credentials is refused', async () => {
    await expect(listen(makeApp({ maxAge: -1 }))).rejects.toThrow(TypeError)
    await expect(listen(makeApp({ credentials: true }))).rejects.toThrow('list the allowed origins, or pass origin: true')
  })

  test('an invalid route .cors() registered before listen() fails listen()', async () => {
    const bad = (options: Partial<CorsOptions>) => new Method({ path: '/bad' }).cors(options).handler(({ response }) => response.success({}))
    await expect(listen(makeApp({}, { extra: [bad({ maxAge: -1 })] }))).rejects.toThrow(TypeError)
    // Default global origin '*' + credentials only on the route: same refusal as the global config.
    await expect(listen(makeApp({}, { extra: [bad({ credentials: true })] }))).rejects.toThrow('list the allowed origins, or pass origin: true')
  })

  test('warnings are logged once per app at listen()', async () => {
    await listen(makeApp({ credentials: true, origin: true }))
    const messages = warn.mock.calls.map((args) => args[0])
    expect(messages.filter((message) => message.includes('reflects every Origin'))).toHaveLength(1)
  })

  test('a risky route override shared by two routes warns once', async () => {
    const twin = (path: string) => new Method({ path }).cors({ origin: /a\.test/ }).handler(({ response }) => response.success({ ok: true }))
    await listen(makeApp({}, { extra: [twin('/twin1'), twin('/twin2')] }))
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain('not anchored')
  })

  test('an app without the plugin, sharing the driver, is untouched', async () => {
    await listen(makeApp())
    const plain = await listen(new AsterFlow({ driver }).controller(routes()[0]!) as App)
    const { header } = await call(plain, '/hello', { headers: ORIGIN })
    expect(header['Access-Control-Allow-Origin']).toBeUndefined()
    expect(header.Vary).toBeUndefined()
    expect(driver.classes.get(AsterResponse)).toBe(AsterResponse)
    expect(Object.getPrototypeOf(driver)).toBe(Adapter.prototype)
  })

  test('dispatch before listen(): the hook is inert', async () => {
    const { status, header } = await call(makeApp(), '/hello', { headers: ORIGIN })
    expect(status).toBe(200)
    expect(header['Access-Control-Allow-Origin']).toBeUndefined()
  })
})

describe('cors plugin: actual requests', () => {
  test('default config allows any origin with "*"', async () => {
    const app = await listen(makeApp())
    const { status, header, web } = await call(app, '/hello', { headers: ORIGIN })
    expect(status).toBe(200)
    expect(header['Access-Control-Allow-Origin']).toBe('*')
    expect(header['Access-Control-Allow-Credentials']).toBeUndefined()
    expect(web.headers.get('vary')).toBe('Origin')
  })

  test('no Origin header: only Vary', async () => {
    const app = await listen(makeApp())
    const { header } = await call(app, '/hello')
    expect(header['Access-Control-Allow-Origin']).toBeUndefined()
    expect(header.Vary).toBe('Origin')
  })

  test('string allowlist is normalized and exact', async () => {
    const app = await listen(makeApp({ origin: 'https://A.test/' }))
    expect((await call(app, '/hello', { headers: ORIGIN })).header['Access-Control-Allow-Origin']).toBe('https://a.test')
    const denied = await call(app, '/hello', { headers: { origin: 'https://b.test' } })
    expect(denied.header['Access-Control-Allow-Origin']).toBeUndefined()
    expect(denied.header.Vary).toBe('Origin')
  })

  test('origin: true with credentials reflects the origin, never "*"', async () => {
    const app = await listen(makeApp({ origin: true, credentials: true, exposedHeaders: ['X-Id', '*'] }))
    const { header } = await call(app, '/hello', { headers: ORIGIN })
    expect(header['Access-Control-Allow-Origin']).toBe('https://a.test')
    expect(header['Access-Control-Allow-Credentials']).toBe('true')
    expect(header['Access-Control-Expose-Headers']).toBe('X-Id')
  })

  test('async matcher; a throwing matcher denies and is logged', async () => {
    const app = await listen(makeApp({ origin: async (origin) => {
      if (origin === 'https://err.test') throw new Error('nope')
      return origin.endsWith('.test')
    } }))
    expect((await call(app, '/hello', { headers: ORIGIN })).header['Access-Control-Allow-Origin']).toBe('https://a.test')
    const failed = await call(app, '/hello', { headers: { origin: 'https://err.test' } })
    expect(failed.status).toBe(200)
    expect(failed.header['Access-Control-Allow-Origin']).toBeUndefined()
    expect(error).toHaveBeenCalledTimes(1)
    expect(error).toHaveBeenCalledWith('CORS origin matcher failed; origin denied', expect.any(Error), { Origin: 'https://err.test' })
  })

  test('error paths keep the headers: 404, 422 and handler 500', async () => {
    const app = await listen(makeApp())
    for (const [path, init, code] of [
      ['/missing', { headers: ORIGIN }, 404],
      ['/valid', { method: 'POST', headers: { ...ORIGIN, 'content-type': 'application/json' }, body: '{}' }, 422],
      ['/boom', { headers: ORIGIN }, 500]
    ] as const) {
      const { status, web } = await call(app, path, init)
      expect(status).toBe(code)
      expect(web.headers.get('access-control-allow-origin')).toBe('*')
      expect(web.headers.get('vary')).toBe('Origin')
    }
  })

  test('Vary set by the handler is merged under one key; "*" absorbs', async () => {
    const app = await listen(makeApp())
    const merged = await call(app, '/vary', { headers: ORIGIN })
    expect(Object.keys(merged.header).filter((name) => name.toLowerCase() === 'vary')).toEqual(['Vary'])
    expect(merged.web.headers.get('vary')).toBe('Accept-Encoding, Origin')
    expect((await call(app, '/vary-star', { headers: ORIGIN })).web.headers.get('vary')).toBe('*')
  })

  test('a non-string Vary from untyped handler code is coerced and merged; null/undefined are ignored', async () => {
    const loose = (path: string, value: unknown) => new Method({ path }).handler(({ response }) => {
      response.context = { ...response.context, header: { ...response.context.header, Vary: value as string } }
      return response.success({ ok: true })
    })
    const app = await listen(makeApp({}, { extra: [loose('/vary-num', 5), loose('/vary-undef', undefined), loose('/vary-null', null)] }))
    const numeric = await call(app, '/vary-num', { headers: ORIGIN })
    expect(numeric.status).toBe(200)
    expect(numeric.web.headers.get('vary')).toBe('5, Origin')
    for (const path of ['/vary-undef', '/vary-null']) {
      const { status, header } = await call(app, path, { headers: ORIGIN })
      expect(status).toBe(200)
      expect(header.Vary).toBe('Origin')
    }
  })

  test('cookies, custom headers and body set by the handler survive', async () => {
    const app = await listen(makeApp())
    const { web } = await call(app, '/cookie', { headers: ORIGIN })
    expect(web.headers.get('set-cookie')).toContain('sid=x')
    expect(web.headers.get('x-custom')).toBe('1')
    expect(web.headers.get('access-control-allow-origin')).toBe('*')
    expect(await web.json()).toEqual({ ok: true })
  })

  test('handler-set Access-Control-* headers are replaced by the policy under a single key', async () => {
    const app = await listen(makeApp())
    const { header, web } = await call(app, '/handler-cors', { headers: ORIGIN })
    expect(web.headers.get('access-control-allow-origin')).toBe('*')
    expect(web.headers.get('access-control-allow-credentials')).toBeNull()
    expect(Object.keys(header).filter((name) => name.toLowerCase() === 'access-control-allow-origin')).toHaveLength(1)
  })

  test('denied origin: handler-set ACAO/ACAC never reach the client', async () => {
    const app = await listen(makeApp({ origin: 'https://ok.test' }))
    const { header } = await call(app, '/handler-cors', { headers: { origin: 'https://evil.test' } })
    expect(header).toEqual({ Vary: 'Origin' })
  })

  test('.cors(false) keeps handler-set Access-Control-* headers untouched', async () => {
    const app = await listen(makeApp())
    const { header, web } = await call(app, '/handler-cors-off', { headers: ORIGIN })
    expect(header).toEqual({ 'access-control-allow-origin': 'https://evil.test' })
    expect(web.headers.get('access-control-allow-origin')).toBe('https://evil.test')
    expect(web.headers.get('vary')).toBeNull()
  })

  test('route override and .cors(false)', async () => {
    const app = await listen(makeApp())
    expect((await call(app, '/only', { headers: ORIGIN })).header['Access-Control-Allow-Origin']).toBeUndefined()
    expect((await call(app, '/only', { headers: { origin: 'https://only.test' } })).header['Access-Control-Allow-Origin']).toBe('https://only.test')
    const off = await call(app, '/off', { headers: ORIGIN })
    expect(off.header['Access-Control-Allow-Origin']).toBeUndefined()
    expect(off.header.Vary).toBeUndefined()
  })

  test('path-less new Method().type(...).cors(...) mounted by path (fs style)', async () => {
    const off = new Method().type(Method.GET).cors(false).handler(({ response }) => response.success({ ok: true }))
    const only = new Method().type(Method.PUT).cors({ origin: 'https://only.test' }).handler(({ response }) => response.success({ put: true }))
    RouteInspector.mount(off, '/fs-off')
    RouteInspector.mount(only, '/fs-only')
    const app = await listen(makeApp({}, { extra: [off, only] }))
    const disabled = await call(app, '/fs-off', { headers: ORIGIN })
    expect(disabled.status).toBe(200)
    expect(disabled.header['Access-Control-Allow-Origin']).toBeUndefined()
    const denied = await call(app, '/fs-only', { method: 'PUT', headers: ORIGIN })
    expect(denied.header['Access-Control-Allow-Origin']).toBeUndefined()
    const allowed = await call(app, '/fs-only', { method: 'PUT', headers: { origin: 'https://only.test' } })
    expect(allowed.status).toBe(200)
    expect(allowed.header['Access-Control-Allow-Origin']).toBe('https://only.test')
  })

  test('new Method({ path }).type(Method.PUT).cors(...) chain', async () => {
    const route = new Method({ path: '/typed-put' }).type(Method.PUT).cors({ origin: 'https://only.test' }).handler(({ response }) => response.success({ ok: true }))
    const app = await listen(makeApp({}, { extra: [route] }))
    expect((await call(app, '/typed-put', { method: 'PUT', headers: { origin: 'https://only.test' } })).header['Access-Control-Allow-Origin']).toBe('https://only.test')
  })

  test('undefined keys in a route override keep the global values', async () => {
    const loose = new Method({ path: '/loose' }).cors({ allowedHeaders: undefined, origin: undefined }).handler(({ response }) => response.success({ ok: true }))
    const app = await listen(makeApp({ origin: 'https://a.test', allowedHeaders: ['X-A'] }, { extra: [loose] }))
    const { header } = await call(app, '/loose', preflight('GET', { 'access-control-request-headers': 'X-Evil' }))
    expect(header['Access-Control-Allow-Origin']).toBe('https://a.test')
    expect(header['Access-Control-Allow-Headers']).toBe('x-a')
  })

  test('a route added after listen() with invalid options is denied and logged once', async () => {
    const app = await listen(makeApp())
    app.controller(new Method({ path: '/late' }).cors({ maxAge: -1 }).handler(({ response }) => response.success({ ok: true })))
    for (let i = 0; i < 2; i++) {
      const { status, header } = await call(app, '/late', { headers: ORIGIN })
      expect(status).toBe(200)
      expect(header['Access-Control-Allow-Origin']).toBeUndefined()
      expect(header.Vary).toBe('Origin')
    }
    expect(error).toHaveBeenCalledTimes(1)
    expect(error).toHaveBeenCalledWith('CORS: invalid route options; cross-origin access is denied on this route', expect.any(TypeError), { Path: '/late' })
  })

  test('a risky route added after listen() still has its warning logged', async () => {
    const app = await listen(makeApp())
    app.controller(new Method({ path: '/late-risky' }).cors({ origin: /^https:\/\/a.test$/ }).handler(({ response }) => response.success({ ok: true })))
    await call(app, '/late-risky', { headers: ORIGIN })
    await call(app, '/late-risky', { headers: ORIGIN })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain('unescaped "."')
  })

  test('OPTIONS without Access-Control-Request-Method is not a preflight', async () => {
    const app = await listen(makeApp())
    const { status, header } = await call(app, '/hello', { method: 'OPTIONS', headers: ORIGIN })
    expect(status).toBe(404)
    expect(header['Access-Control-Allow-Origin']).toBe('*')
    expect(header['Access-Control-Allow-Methods']).toBeUndefined()
  })
})

describe('cors plugin: preflight', () => {
  test('answered with 204 and no body', async () => {
    const app = await listen(makeApp({ maxAge: 600 }))
    const { status, header, web } = await call(app, '/put', preflight('PUT', { 'access-control-request-headers': 'X-A, Content-Type, x-a ,bad header' }))
    expect(status).toBe(204)
    expect(web.body).toBeNull()
    expect(web.headers.get('content-type')).toBeNull()
    expect(header['Access-Control-Allow-Origin']).toBe('*')
    expect(header['Access-Control-Allow-Methods']).toBe(ALL_METHODS)
    expect(header['Access-Control-Allow-Headers']).toBe('x-a, content-type')
    expect(header['Access-Control-Max-Age']).toBe('600')
    expect(web.headers.get('vary')).toBe(PREFLIGHT_VARY)
  })

  test('the plugin 204 goes through the Node transport with no body and no Content-Type', async () => {
    const app = await listen(makeApp())
    const node = await callNode(app, '/put', preflight())
    expect(node.writes).toBe(1)
    expect(node.head.status).toBe(204)
    expect(node.body ?? null).toBeNull()
    expect(node.head.headers['content-type']).toBeUndefined()
    expect(Object.keys(node.head.headers).filter((name) => name === 'access-control-allow-origin')).toHaveLength(1)
    expect(node.head.headers['access-control-allow-origin']).toBe('*')
    expect(node.head.headers.vary).toBe(PREFLIGHT_VARY)
  })

  test('actual responses through the Node transport carry each header once', async () => {
    const app = await listen(makeApp())
    const node = await callNode(app, '/cookie', { headers: ORIGIN })
    expect(node.head.status).toBe(200)
    expect(node.head.headers['access-control-allow-origin']).toBe('*')
    expect(node.head.headers.vary).toBe('Origin')
    expect(node.head.headers['set-cookie']).toEqual(['sid=x'])
    expect(node.body).toBe('{"ok":true}')
  })

  test('core null-body serialization keeps CORS headers on a swapped 204 regardless of which object answered', async () => {
    // Another plugin replaces the preflight response in `onSend` with a new 204 (body '' + text/plain).
    // Created by the app's class (`instance.classes`), like every object that receives the per-app mixins.
    const swapper = Plugin.create({ name: 'swapper' }).on('onSend', ({ instance, response }) => {
      if (response.getStatus() !== 204) return
      const fresh = new (instance.classes.get(AsterResponse))().status(204).send('')
      fresh.context = { ...fresh.context, header: { ...response.context.header } }
      return fresh
    })
    const app = await listen(makeApp({}, { after: [swapper] }))
    const swapped = await call(app, '/put', preflight())
    expect(swapped.status).toBe(204)
    expect(swapped.web.body).toBeNull()
    expect(swapped.web.headers.get('content-type')).toBeNull()
    expect(swapped.web.headers.get('access-control-allow-origin')).toBe('*')
    const node = await callNode(app, '/put', preflight())
    expect(node.body ?? null).toBeNull()
    expect(node.head.headers['content-type']).toBeUndefined()
  })

  test('core null-body serialization of a handler 204/304 keeps CORS headers; a handler Content-Type is kept; streams are left to the core', async () => {
    const empty = new Method({ path: '/empty' }).handler(({ response }) => response.status(204).send(''))
    const typed = new Method({ path: '/typed' }).handler(({ response }) => response.setHeader('Content-Type', 'application/x-a').status(304).send('x'))
    const app = await listen(makeApp({}, { extra: [empty, typed] }))
    const plain = await call(app, '/empty', { headers: ORIGIN })
    expect(plain.status).toBe(204)
    expect(plain.web.body).toBeNull()
    expect(plain.web.headers.get('content-type')).toBeNull()
    expect(plain.web.headers.get('access-control-allow-origin')).toBe('*')
    const kept = await call(app, '/typed', { headers: ORIGIN })
    expect(kept.status).toBe(304)
    expect(kept.web.body).toBeNull()
    expect(kept.web.headers.get('content-type')).toBe('application/x-a')
  })

  test('unknown path still gets 204; optionsSuccessStatus 200', async () => {
    expect((await call(await listen(makeApp()), '/nowhere', preflight())).status).toBe(204)
    const ok = await call(await listen(makeApp({ optionsSuccessStatus: 200 })), '/nowhere', preflight())
    // 200 is not a "null body" status: an empty body is valid on every runtime.
    expect(ok.status).toBe(200)
    expect(await ok.web.text()).toBe('')
  })

  test('credentialed preflight carries Allow-Credentials', async () => {
    const app = await listen(makeApp({ origin: 'https://a.test', credentials: true }))
    const { web } = await call(app, '/put', preflight())
    expect(web.headers.get('access-control-allow-origin')).toBe('https://a.test')
    expect(web.headers.get('access-control-allow-credentials')).toBe('true')
  })

  test('disallowed origin: ok status, no CORS headers but Vary', async () => {
    const app = await listen(makeApp({ origin: 'https://b.test' }))
    const { status, header, web } = await call(app, '/put', preflight())
    expect(status).toBe(204)
    expect(header['Access-Control-Allow-Origin']).toBeUndefined()
    expect(header['Access-Control-Allow-Methods']).toBeUndefined()
    expect(web.headers.get('vary')).toBe(PREFLIGHT_VARY)
  })

  test('by default the plugin answers a preflight and the OPTIONS route handler never runs', async () => {
    let runs = 0
    const counted = new Method({ path: '/counted', methods: ['options'] }).handler(({ response }) => {
      runs++
      return response.success({ handled: true })
    })
    const app = await listen(makeApp({}, { extra: [counted] }))
    for (const path of ['/counted', '/opts']) {
      const { status, web, response } = await call(app, path, preflight('OPTIONS'))
      expect(status).toBe(204)
      expect(web.body).toBeNull()
      expect(web.headers.get('access-control-allow-origin')).toBe('*')
      expect(response.body).not.toEqual({ handled: true })
    }
    expect(runs).toBe(0)
  })

  test('malformed Access-Control-Request-Method ("" or a list) is a preflight on the global policy', async () => {
    const app = await listen(makeApp())
    for (const [path, method] of [['/hello', ''], ['/only', 'GET, PUT']] as const) {
      const { status, web } = await call(app, path, preflight(method))
      expect(status).toBe(204)
      expect(web.body).toBeNull()
      expect(web.headers.get('access-control-allow-origin')).toBe('*')
      expect(web.headers.get('vary')).toBe(PREFLIGHT_VARY)
    }
  })

  test('preflightContinue lets the OPTIONS route (or the 404) answer', async () => {
    const app = await listen(makeApp({ preflightContinue: true }))
    const handled = await call(app, '/opts', preflight('GET'))
    expect(handled.response.body).toEqual({ handled: true })
    expect(handled.header['Access-Control-Allow-Origin']).toBe('*')
    const missing = await call(app, '/put', preflight())
    expect(missing.status).toBe(404)
    expect(missing.header['Access-Control-Allow-Methods']).toBe(ALL_METHODS)
  })

  test('route policy of the requested method; .cors(false) falls through', async () => {
    const app = await listen(makeApp())
    const only = await call(app, '/only', preflight('GET'))
    expect(only.status).toBe(204)
    expect(only.header['Access-Control-Allow-Origin']).toBeUndefined()
    const off = await call(app, '/off', preflight('GET'))
    expect(off.status).toBe(404)
    expect(off.header['Access-Control-Allow-Origin']).toBeUndefined()
  })

  test('route lookup: lowercase requested method; unregistered method uses the global policy', async () => {
    const app = await listen(makeApp())
    const lower = await call(app, '/only', preflight('get'))
    expect(lower.status).toBe(204)
    expect(lower.header['Access-Control-Allow-Origin']).toBeUndefined()
    const other = await call(app, '/only', preflight('DELETE'))
    expect(other.status).toBe(204)
    expect(other.header['Access-Control-Allow-Origin']).toBe('*')
  })

  test('private network access', async () => {
    const extra = { 'access-control-request-private-network': 'true' }
    const on = await call(await listen(makeApp({ allowPrivateNetwork: true })), '/put', preflight('PUT', extra))
    expect(on.header['Access-Control-Allow-Private-Network']).toBe('true')
    const off = await call(await listen(makeApp()), '/put', preflight('PUT', extra))
    expect(off.header['Access-Control-Allow-Private-Network']).toBeUndefined()
  })
})

describe('cors plugin: responses built outside the hook (final onSend)', () => {
  test('a plugin registered before cors short-circuits: headers still applied', async () => {
    const limiter = Plugin.create({ name: 'limiter' }).on('onRequest', () => new AsterResponse().status(429).send('slow down'))
    const app = await listen(makeApp({}, { before: [limiter] }))
    const { status, header } = await call(app, '/only', { headers: { origin: 'https://only.test' } })
    expect(status).toBe(429)
    expect(header['Access-Control-Allow-Origin']).toBe('https://only.test')
    const preflighted = await call(app, '/put', preflight())
    expect(preflighted.status).toBe(429)
    expect(preflighted.header['Access-Control-Allow-Methods']).toBe(ALL_METHODS)
    expect((await call(app, '/off', { headers: ORIGIN })).header.Vary).toBeUndefined()
    // HEAD on a GET route with .cors(false): the recompute (routes.find HEAD->GET) finds the route and applies nothing.
    const head = await call(app, '/off', { method: 'HEAD', headers: ORIGIN })
    expect(head.status).toBe(429)
    expect(head.header['Access-Control-Allow-Origin']).toBeUndefined()
    expect(head.header.Vary).toBeUndefined()
  })

  test('handle without registered state (beforeInitialize never ran) does nothing', async () => {
    const app = makeApp()
    const response = new AsterResponse()
    const request = makeRequest(app, '/hello', { headers: ORIGIN })
    const args = { instance: app, request, response } as unknown as Parameters<typeof CorsRuntime.handle>[0]
    expect(await CorsRuntime.handle(args)).toBeUndefined()
    expect(await CorsRuntime.finalize(args)).toBe(response)
    expect(response.context.header).toEqual({})
  })

  test('a plugin hook that throws: the adapter 500 gets the headers', async () => {
    const thrower = Plugin.create({ name: 'thrower' }).on('onRequest', () => { throw new Error('hook failed') })
    const app = await listen(makeApp({}, { after: [thrower] }))
    const { status, header } = await call(app, '/hello', { headers: ORIGIN })
    expect(status).toBe(500)
    expect(header['Access-Control-Allow-Origin']).toBe('*')
    expect(header.Vary).toBe('Origin')
  })

  test('another plugin onSend that throws: the core 500 still gets the headers (final onSend runs on the replacement)', async () => {
    const bad = Plugin.create({ name: 'bad' }).on('onSend', () => { throw new Error('send failed') })
    const app = await listen(makeApp({}, { after: [bad] }))
    const { status, header } = await call(app, '/hello', { headers: ORIGIN })
    expect(status).toBe(500)
    expect(header['Access-Control-Allow-Origin']).toBe('*')
    expect(header.Vary).toBe('Origin')

    const preflighted = await call(app, '/put', preflight('PUT', { 'access-control-request-headers': 'X-A' }))
    expect(preflighted.status).toBe(500)
    expect(preflighted.header['Access-Control-Allow-Origin']).toBe('*')
    expect(preflighted.header.Vary).toBe(PREFLIGHT_VARY)
  })

  test('finalize without registered state leaves the response alone', async () => {
    const app = makeApp()
    const response = new AsterResponse()
    const args = { instance: app, request: makeRequest(app, '/hello', { headers: ORIGIN }), response } as unknown as Parameters<typeof CorsRuntime.finalize>[0]
    expect(await CorsRuntime.finalize(args)).toBe(response)
    expect(response.context.header).toEqual({})
  })

  test('preflight for an \'all\' route uses that route .cors() policy', async () => {
    const any = new Method({ path: '/any', methods: ['all'] }).cors({ origin: 'https://a.example' }).handler(({ response }) => response.success({ ok: true }))
    const app = await listen(makeApp({}, { extra: [any] }))
    const allowed = await call(app, '/any', preflight('PUT', { origin: 'https://a.example' }))
    expect(allowed.status).toBe(204)
    expect(allowed.header['Access-Control-Allow-Origin']).toBe('https://a.example')
    const denied = await call(app, '/any', preflight('PUT', { origin: 'https://b.example' }))
    expect(denied.header['Access-Control-Allow-Origin']).toBeUndefined()
  })

  test('HEAD on a GET route with .cors(false) gets no CORS headers', async () => {
    const app = await listen(makeApp())
    const { header } = await call(app, '/off', { method: 'HEAD', headers: ORIGIN })
    expect(header['Access-Control-Allow-Origin']).toBeUndefined()
    expect(header.Vary).toBeUndefined()
  })

  test('CorsPolicy.DEFAULTS is the plugin default config', () => {
    expect(corsPlugin.defaultConfig).toEqual(CorsPolicy.DEFAULTS)
  })
})
