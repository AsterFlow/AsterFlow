import { afterEach, beforeEach, describe, expect, mock, spyOn, test, type Mock } from 'bun:test'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { z } from 'zod'
import { AsterFlow, Logger, type AnyAsterflow } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { MixinConflictError, Plugin, type AnyPlugin } from '../packages/plugin/src/index'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { Method, type AnyRouter, RouteInspector } from '../packages/router/src/index'
import { HelmetResponse } from '../plugins/helmet/src/controllers/HelmetResponse'
import { HelmetRuntime } from '../plugins/helmet/src/controllers/HelmetRuntime'
import * as helmet from '../plugins/helmet/src/index'
import defaultExport, { ContentSecurityPolicy, HelmetHeaders, HelmetPolicy, helmetPlugin, type HelmetOptions } from '../plugins/helmet/src/index'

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

const ok = new Method({ path: '/hello' }).handler(({ response }) => response.success({ ok: true }))
const routes = () => [
  ok,
  new Method({ path: '/boom' }).handler(() => { throw new Error('boom') }),
  new Method({ path: '/valid', methods: ['post'] }).schema(z.object({ name: z.string() })).handler(({ response }) => response.success({ ok: true })),
  // Target style: verb via `.type()`; the path stays because the test does not use fs.
  new Method({ path: '/typed' }).type(Method.POST).schema(z.object({ name: z.string() }))
    .helmet({ xFrameOptions: false })
    .handler(({ response }) => response.success({ ok: true })),
  new Method({ path: '/own' }).handler(({ response }) => response
    .setHeader('Content-Security-Policy', 'default-src https:')
    .setHeader('x-frame-options' as 'X-Frame-Options', 'DENY')
    .success({ ok: true })),
  new Method({ path: '/powered' }).handler(({ response }) => response.setHeader('X-Powered-By', 'PHP/5').success({ ok: true })),
  new Method({ path: '/nonce' }).handler(({ response }) => {
    const first = response.cspNonce
    return response.success({ first, second: response.cspNonce })
  }),
  new Method({ path: '/route-nonce' })
    .helmet({ contentSecurityPolicy: { directives: { scriptSrc: ['\'self\'', ContentSecurityPolicy.NONCE] } } })
    .handler(({ response }) => response.success({ n: response.cspNonce })),
  new Method({ path: '/drop-nonce' })
    .helmet({ contentSecurityPolicy: { directives: { scriptSrc: ['\'self\''] } } })
    .handler(({ response }) => response.success({ n: response.cspNonce ?? null })),
  new Method({ path: '/no-csp-nonce' })
    .helmet({ contentSecurityPolicy: false })
    .handler(({ response }) => response.success({ n: response.cspNonce ?? null })),
  new Method({ path: '/stream-nonce' }).handler(({ response }) => response
    .setHeader('Content-Type', 'text/html')
    .stream((async function * () {
      // First read of the nonce only inside the stream, after the headers.
      yield `<script nonce="${response.cspNonce}"></script>`
    })())),
  new Method({ path: '/off-nonce' }).helmet(false).handler(({ response }) => response.success({ n: response.cspNonce ?? null })),
  new Method({ path: '/own-nonce' }).handler(({ response }) => response
    .setHeader('X-Frame-Options', 'DENY')
    .success({ n: response.cspNonce })),
  new Method({ path: '/off' }).helmet(false).handler(({ response }) => response.setHeader('X-Powered-By', 'x').success({ ok: true })),
  new Method({ path: '/custom-boom' }).helmet({ xFrameOptions: false }).handler(() => { throw new Error('boom') }),
  new Method({ path: '/off-boom' }).helmet(false).handler(() => { throw new Error('boom') }),
  new Method({ path: '/keep-powered' }).helmet({ xPoweredBy: false }).handler(({ response }) => response.setHeader('X-Powered-By', 'PHP/5').success({ ok: true })),
  new Method({ path: '/strip-powered' }).helmet({ xPoweredBy: true }).handler(({ response }) => response.setHeader('X-Powered-By', 'PHP/5').success({ ok: true })),
  new Method({ path: '/custom', methods: ['get', 'post'] })
    .helmet({ xFrameOptions: false, contentSecurityPolicy: { directives: { frameAncestors: ['\'none\''] } } })
    .schema(z.object({ name: z.string() }).optional())
    .handler(({ response }) => response.success({ ok: true }))
]

interface AppSetup {
  before?: AnyPlugin[]
  after?: AnyPlugin[]
  extra?: AnyRouter[]
}
function makeApp(options?: HelmetOptions, { before = [], after = [], extra = [] }: AppSetup = {}): AnyAsterflow {
  const app: AnyAsterflow = new AsterFlow({ driver })
  for (const plugin of before) app.use(plugin)
  app.use(helmetPlugin, options)
  for (const plugin of after) app.use(plugin)
  for (const route of [...routes(), ...extra]) app.controller(route)
  return app
}

const listen = async (app: AnyAsterflow) => {
  await Reflect.apply(app.listen, app, [{}])
  return app
}

interface Init { method?: string, headers?: Record<string, string>, body?: string }
const driverOf = (app: AnyAsterflow) => app.driver as Adapter<Runtime.Bun>

function makeRequest(app: AnyAsterflow, path: string, init: Init = {}) {
  const raw = new globalThis.Request(`http://local${path}`, init)
  const RequestClass = app.classes.get(Request)
  return new RequestClass<Runtime.Bun>(raw, {
    getBody: async () => raw.headers.get('content-type') === 'application/json' ? raw.json() : undefined,
    getHeaders: () => Object.fromEntries(raw.headers),
    getMethod: () => raw.method,
    getPathname: () => new URL(raw.url).pathname
  })
}

async function call(app: AnyAsterflow, path: string, init: Init = {}) {
  const response = await driverOf(app).dispatch(makeRequest(app, path, init), (r) => r)
  if (!response) throw new Error('dispatch resolved undefined')
  const web = response.toResponse()
  return { response, status: web.status, headers: web.headers, web }
}

async function callNode(app: AnyAsterflow, path: string, withRemoveHeader = true) {
  const removeHeader = mock((name: string) => void name)
  const heads: Array<{ status: number, headers: Record<string, unknown> }> = []
  const output = {
    writeHead: (status: number, headers: Record<string, unknown>) => { heads.push({ status, headers }) },
    end: () => {},
    ...withRemoveHeader ? { removeHeader } : {}
  }
  await driverOf(app).dispatch(makeRequest(app, path), (r) => r.toServerResponse(output as unknown as ServerResponse))
  return { head: heads[0]!, removeHeader }
}

const json = { method: 'POST', headers: { 'content-type': 'application/json' } }
const lower = (record: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(record).map(([k, v]) => [k.toLowerCase(), v]))

/**
 * Helmet v8 defaults written by hand (helmetjs/helmet v8.x, `index.ts` and
 * `middlewares/content-security-policy/index.ts`): we do not compare the plugin with
 * its own `HelmetHeaders.DEFAULTS`. Single copy: test/helmet-policy.test.ts uses
 * `HelmetHeaders.DEFAULTS`, whose parity is verified here.
 */
const HELMET_V8: Readonly<Record<string, string>> = {
  'Content-Security-Policy': 'default-src \'self\';base-uri \'self\';font-src \'self\' https: data:;form-action \'self\';frame-ancestors \'self\';img-src \'self\' data:;object-src \'none\';script-src \'self\';script-src-attr \'none\';style-src \'self\' https: \'unsafe-inline\';upgrade-insecure-requests',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Origin-Agent-Cluster': '?1',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-DNS-Prefetch-Control': 'off',
  'X-Download-Options': 'noopen',
  'X-Frame-Options': 'SAMEORIGIN',
  'X-Permitted-Cross-Domain-Policies': 'none',
  'X-XSS-Protection': '0'
}

/** All helmet headers present (with the helmet v8 default values). */
function expectDefaults(headers: Headers) {
  for (const [name, value] of Object.entries(HELMET_V8)) expect(headers.get(name)).toBe(value)
}

/** No helmet header present. */
function expectNone(headers: Headers) {
  for (const name of Object.keys(HELMET_V8)) expect(headers.get(name)).toBeNull()
}

describe('helmet v8 parity', () => {
  test('HelmetHeaders.DEFAULTS equals the hand-written helmet v8 defaults', () => {
    expect<Readonly<Record<string, string>>>(HelmetHeaders.DEFAULTS).toEqual(HELMET_V8)
    expect(Object.isFrozen(HelmetHeaders.DEFAULTS)).toBe(true)
  })

  test('each compiler without arguments returns the helmet v8 default', () => {
    const compiled = [
      HelmetHeaders.crossOriginOpenerPolicy(),
      HelmetHeaders.crossOriginResourcePolicy(),
      HelmetHeaders.originAgentCluster(),
      HelmetHeaders.referrerPolicy(),
      HelmetHeaders.strictTransportSecurity(),
      HelmetHeaders.xContentTypeOptions(),
      HelmetHeaders.xDnsPrefetchControl(),
      HelmetHeaders.xDownloadOptions(),
      HelmetHeaders.xFrameOptions(),
      HelmetHeaders.xPermittedCrossDomainPolicies(),
      HelmetHeaders.xXssProtection()
    ]
    expect(Object.fromEntries(compiled.map((header) => header!))).toEqual(
      Object.fromEntries(Object.entries(HELMET_V8).filter(([name]) => name !== 'Content-Security-Policy'))
    )
    expect(new ContentSecurityPolicy().value()).toBe(HELMET_V8['Content-Security-Policy']!)
    expect(HelmetHeaders.crossOriginEmbedderPolicy(true)).toEqual(['Cross-Origin-Embedder-Policy', 'require-corp'])
  })
})

describe('helmet plugin: exports and registration', () => {
  test('default export, decorations and internal mixin', () => {
    expect(defaultExport).toBe(helmetPlugin)
    expect(helmetPlugin.name).toBe('helmet')
    expect(helmetPlugin.mixins).toEqual([HelmetResponse])
    expect(helmetPlugin.defaultConfig).toEqual({})
    expect(Object.keys(helmet)).not.toContain('HelmetResponse')
    expect(Object.keys(helmet)).not.toContain('HelmetRuntime')
    expect(Object.keys(helmet)).not.toContain('HelmetValidation')
  })

  test('invalid options fail on listen(), with a hint for legacy helmet names', async () => {
    await expect(listen(makeApp({ hsts: {} } as HelmetOptions))).rejects.toThrow('Did you mean "strictTransportSecurity"?')
    await expect(listen(makeApp({ nope: true } as HelmetOptions))).rejects.toThrow('unknown option "nope"')
    await expect(listen(makeApp({ strictTransportSecurity: { maxAge: -1 } }))).rejects.toThrow(TypeError)
  })

  test('an invalid route override fails listen()', async () => {
    const bad = new Method({ path: '/bad' }).helmet({ xFrameOptions: { action: 'allow-from' as 'deny' } }).handler(({ response }) => response.success({}))
    await expect(listen(makeApp({}, { extra: [bad] }))).rejects.toThrow('frame-ancestors')
  })

  test('CSP warnings are logged once at listen()', async () => {
    const shared = { contentSecurityPolicy: { directives: { scriptSrc: ['\'self\'', '\'unsafe-inline\'', ContentSecurityPolicy.NONCE] } } }
    const twin = (path: string) => new Method({ path }).helmet(shared).handler(({ response }) => response.success({}))
    await listen(makeApp({ contentSecurityPolicy: { reportOnly: true } }, { extra: [twin('/a'), twin('/b')] }))
    const messages = warn.mock.calls.map((args) => String(args[0]))
    expect(messages.filter((message) => message.includes('reported nowhere'))).toHaveLength(1)
    expect(messages.filter((message) => message.includes('upgrade-insecure-requests'))).toHaveLength(1)
    expect(messages.filter((message) => message.includes('\'unsafe-inline\' in script-src'))).toHaveLength(1)
    expect(messages.every((message) => message.startsWith('Helmet: '))).toBe(true)
  })

  test('registering the plugin twice is a mixin conflict', async () => {
    const app: AnyAsterflow = new AsterFlow({ driver })
    app.use(helmetPlugin).use(helmetPlugin).controller(ok)
    await expect(listen(app)).rejects.toThrow(MixinConflictError)
  })

  test('dispatch before listen(): no state, no headers', async () => {
    const { status, headers } = await call(makeApp(), '/hello')
    expect(status).toBe(200)
    expect(headers.get('x-content-type-options')).toBeNull()
  })

  test('an app without the plugin, sharing the driver, is untouched', async () => {
    await listen(makeApp())
    const plain = await listen(new AsterFlow({ driver }).controller(ok) as AnyAsterflow)
    const { headers, response } = await call(plain, '/hello')
    expect(headers.get('x-content-type-options')).toBeNull()
    expect(response.cspNonce).toBeUndefined()
    expect(driver.classes.get(AsterResponse)).toBe(AsterResponse)
  })

  test('two helmet apps keep their own config', async () => {
    const a = await listen(makeApp({ xFrameOptions: { action: 'deny' } }))
    const b = await listen(makeApp({ xFrameOptions: false }))
    expect((await call(a, '/hello')).headers.get('x-frame-options')).toBe('DENY')
    expect((await call(b, '/hello')).headers.get('x-frame-options')).toBeNull()
  })

  test('a plain AsterResponse (not created by the app) gets nothing', async () => {
    await listen(makeApp())
    const response = new AsterResponse().success({ ok: true })
    expect(response.cspNonce).toBeUndefined()
    expect(response.toResponse().headers.get('x-content-type-options')).toBeNull()
    expect(HelmetRuntime.policyOf(response)).toBeNull()
  })
})

describe('helmet plugin: headers on every response', () => {
  test('defaults match helmet v8 on 200', async () => {
    const app = await listen(makeApp())
    const { status, headers } = await call(app, '/hello')
    expect(status).toBe(200)
    expectDefaults(headers)
    expect(headers.get('content-security-policy')).toBe('default-src \'self\';base-uri \'self\';font-src \'self\' https: data:;form-action \'self\';frame-ancestors \'self\';img-src \'self\' data:;object-src \'none\';script-src \'self\';script-src-attr \'none\';style-src \'self\' https: \'unsafe-inline\';upgrade-insecure-requests')
    expect(headers.get('cross-origin-embedder-policy')).toBeNull()
    expect(headers.get('permissions-policy')).toBeNull()
    expect(headers.get('x-powered-by')).toBeNull()
    expect(headers.get('content-type')).toBe('application/json')
  })

  test('404, 422 and 500 from the core', async () => {
    const app = await listen(makeApp())
    const notFound = await call(app, '/missing')
    expect(notFound.status).toBe(404)
    expectDefaults(notFound.headers)
    const invalid = await call(app, '/valid', { ...json, body: JSON.stringify({ name: 1 }) })
    expect(invalid.status).toBe(422)
    expectDefaults(invalid.headers)
    const boom = await call(app, '/boom')
    expect(boom.status).toBe(500)
    expectDefaults(boom.headers)
  })

  test('route built with .type(Method.POST) + .helmet()', async () => {
    const app = await listen(makeApp())
    const okRes = await call(app, '/typed', { ...json, body: JSON.stringify({ name: 'a' }) })
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('x-frame-options')).toBeNull()
    expect(okRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect((await call(app, '/typed', { ...json, body: JSON.stringify({ name: 1 }) })).status).toBe(422)
    expect((await call(app, '/typed')).status).not.toBe(200)
  })

  test('short-circuits by plugins before and after helmet', async () => {
    const before = Plugin.create({ name: 'gate' }).on('onRequest', ({ instance, request }) => {
      if (request.getPathname() === '/custom') return new (instance.classes.get(AsterResponse))().status(401).send('no')
    })
    const after = Plugin.create({ name: 'late' }).on('onRequest', ({ request, response }) => {
      if (request.getPathname() === '/hello') return response.status(429).send('slow')
    })
    const app = await listen(makeApp({}, { before: [before as AnyPlugin], after: [after as AnyPlugin] }))
    const gated = await call(app, '/custom')
    expect(gated.status).toBe(401)
    // Helmet's `onRequest` did not run: the app policy applies, not the route's.
    expectDefaults(gated.headers)
    const limited = await call(app, '/hello')
    expect(limited.status).toBe(429)
    expectDefaults(limited.headers)
  })

  test('the adapter 500 when another plugin\'s onRequest throws', async () => {
    const thrower = Plugin.create({ name: 'thrower' }).on('onRequest', () => { throw new Error('hook') })
    const app = await listen(makeApp({}, { before: [thrower as AnyPlugin] }))
    const { status, headers } = await call(app, '/hello')
    expect(status).toBe(500)
    expectDefaults(headers)
  })

  test('headers set by the handler win (case-insensitive)', async () => {
    const app = await listen(makeApp())
    const { headers } = await call(app, '/own')
    expect(headers.get('content-security-policy')).toBe('default-src https:')
    expect(headers.get('x-frame-options')).toBe('DENY')
    expect(headers.get('x-content-type-options')).toBe('nosniff')
  })

  test('the Node transport carries the headers', async () => {
    const app = await listen(makeApp())
    const { head, removeHeader } = await callNode(app, '/hello')
    expect(head.headers).toMatchObject(lower(HELMET_V8))
    expect(removeHeader).toHaveBeenCalledWith('x-powered-by')
  })
})

describe('helmet plugin: X-Powered-By', () => {
  test('removed from the handler and from the raw ServerResponse', async () => {
    const app = await listen(makeApp())
    expect((await call(app, '/powered')).headers.get('x-powered-by')).toBeNull()
    const { head } = await callNode(app, '/powered')
    expect(head.headers['x-powered-by']).toBeUndefined()
  })

  test('a real node:http ServerResponse: X-Powered-By set before the handler (as Express does) is removed', async () => {
    const dispatchTo = async (app: AnyAsterflow, path: string) => {
      // Socket never connected: the ServerResponse only stores headers and body.
      const res = new ServerResponse(new IncomingMessage(new Socket()))
      res.setHeader('X-Powered-By', 'Express')
      await driverOf(app).dispatch(makeRequest(app, path), (r) => r.toServerResponse(res))
      return res
    }
    const res = await dispatchTo(await listen(makeApp()), '/hello')
    expect(res.statusCode).toBe(200)
    expect(res.getHeader('x-powered-by')).toBeUndefined()
    expect(res.getHeader('x-content-type-options')).toBe('nosniff')

    const kept = await dispatchTo(await listen(makeApp({ xPoweredBy: false })), '/hello')
    expect(kept.getHeader('x-powered-by')).toBe('Express')
    expect(kept.getHeader('x-content-type-options')).toBe('nosniff')
  })

  test('an output without removeHeader is fine', async () => {
    const app = await listen(makeApp())
    const { head } = await callNode(app, '/hello', false)
    expect(head.headers['x-content-type-options']).toBe('nosniff')
  })

  test('xPoweredBy: false keeps it', async () => {
    const app = await listen(makeApp({ xPoweredBy: false }))
    expect((await call(app, '/powered')).headers.get('x-powered-by')).toBe('PHP/5')
    const { removeHeader } = await callNode(app, '/powered')
    expect(removeHeader).not.toHaveBeenCalled()
  })

  test('a route with xPoweredBy: false keeps it while the app removes it', async () => {
    const app = await listen(makeApp())
    const { headers } = await call(app, '/keep-powered')
    expect(headers.get('x-powered-by')).toBe('PHP/5')
    expect(headers.get('x-content-type-options')).toBe('nosniff')
    const { head, removeHeader } = await callNode(app, '/keep-powered')
    expect(head.headers['x-powered-by']).toBe('PHP/5')
    expect(removeHeader).not.toHaveBeenCalled()
  })

  test('a route with xPoweredBy: true removes it while the app keeps it', async () => {
    const app = await listen(makeApp({ xPoweredBy: false }))
    expect((await call(app, '/strip-powered')).headers.get('x-powered-by')).toBeNull()
    const { head, removeHeader } = await callNode(app, '/strip-powered')
    expect(head.headers['x-powered-by']).toBeUndefined()
    expect(removeHeader).toHaveBeenCalledWith('x-powered-by')
    // The other routes follow the app config.
    expect((await call(app, '/powered')).headers.get('x-powered-by')).toBe('PHP/5')
  })
})

describe('helmet plugin: configuration', () => {
  test('every header can be disabled', async () => {
    const off: HelmetOptions = {
      contentSecurityPolicy: false, strictTransportSecurity: false, xContentTypeOptions: false, xFrameOptions: false,
      referrerPolicy: false, crossOriginOpenerPolicy: false, crossOriginResourcePolicy: false, crossOriginEmbedderPolicy: false,
      originAgentCluster: false, xDnsPrefetchControl: false, xDownloadOptions: false, xPermittedCrossDomainPolicies: false,
      permissionsPolicy: false, xXssProtection: false
    }
    const app = await listen(makeApp(off))
    const { headers } = await call(app, '/hello')
    expectNone(headers)
  })

  test('custom values', async () => {
    const app = await listen(makeApp({
      strictTransportSecurity: { maxAge: 63072000, preload: true },
      xFrameOptions: { action: 'deny' },
      referrerPolicy: { policy: ['no-referrer', 'strict-origin-when-cross-origin'] },
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      crossOriginEmbedderPolicy: true,
      xDnsPrefetchControl: { allow: true },
      xPermittedCrossDomainPolicies: { permittedPolicies: 'by-content-type' },
      permissionsPolicy: { camera: [], geolocation: ['self', 'https://a.test'], fullscreen: '*' },
      contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ['\'none\''], 'img-src': new Set(['\'self\'']) } }
    }))
    const { headers } = await call(app, '/hello')
    expect(headers.get('strict-transport-security')).toBe('max-age=63072000; includeSubDomains; preload')
    expect(headers.get('x-frame-options')).toBe('DENY')
    expect(headers.get('referrer-policy')).toBe('no-referrer,strict-origin-when-cross-origin')
    expect(headers.get('cross-origin-opener-policy')).toBe('same-origin-allow-popups')
    expect(headers.get('cross-origin-resource-policy')).toBe('cross-origin')
    expect(headers.get('cross-origin-embedder-policy')).toBe('require-corp')
    expect(headers.get('x-dns-prefetch-control')).toBe('on')
    expect(headers.get('x-permitted-cross-domain-policies')).toBe('by-content-type')
    expect(headers.get('permissions-policy')).toBe('camera=(), geolocation=(self "https://a.test"), fullscreen=*')
    expect(headers.get('content-security-policy')).toBe('default-src \'none\';img-src \'self\'')
  })

  test('report-only CSP uses the report-only header name', async () => {
    const app = await listen(makeApp({ contentSecurityPolicy: { reportOnly: true, directives: { reportUri: ['/csp'], upgradeInsecureRequests: null } } }))
    const { headers } = await call(app, '/hello')
    expect(headers.get('content-security-policy')).toBeNull()
    expect(headers.get('content-security-policy-report-only')).toEndWith('report-uri /csp')
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('helmet plugin: nonce', () => {
  const nonceApp = () => listen(makeApp({ contentSecurityPolicy: { directives: { scriptSrc: ['\'self\'', ContentSecurityPolicy.NONCE] } } }))

  test('not emitted until read', async () => {
    const { headers } = await call(await nonceApp(), '/hello')
    expect(headers.get('content-security-policy')).toContain(';script-src \'self\';')
    expect(headers.get('content-security-policy')).not.toContain('nonce-')
  })

  test('stable per response, unique across responses, in the header', async () => {
    const app = await nonceApp()
    const one = await call(app, '/nonce')
    const two = await call(app, '/nonce')
    const body = await one.web.json() as { first: string, second: string }
    const other = await two.web.json() as { first: string }
    expect(body.first).toMatch(/^[A-Za-z0-9+/]{22}==$/)
    expect(body.second).toBe(body.first)
    expect(other.first).not.toBe(body.first)
    expect(one.headers.get('content-security-policy')).toContain(`;script-src 'self' 'nonce-${body.first}';`)
    expect(one.response.cspNonce).toBe(body.first)
  })

  test('without NONCE in the policy, cspNonce is undefined and nothing is emitted', async () => {
    const { headers, web, response } = await call(await listen(makeApp()), '/nonce')
    expect(await web.json()).toEqual({})
    expect(response.cspNonce).toBeUndefined()
    expect(headers.get('content-security-policy')).toBe(HelmetHeaders.DEFAULTS['Content-Security-Policy'])
  })

  test('with contentSecurityPolicy: false, cspNonce is undefined', async () => {
    const { headers, response } = await call(await listen(makeApp({ contentSecurityPolicy: false })), '/nonce')
    expect(response.cspNonce).toBeUndefined()
    expect(headers.get('content-security-policy')).toBeNull()
  })

  test('NONCE together with \'unsafe-inline\': a response that never reads the nonce drops \'unsafe-inline\'', async () => {
    const app = await listen(makeApp({ contentSecurityPolicy: { directives: { scriptSrc: ['\'self\'', '\'unsafe-inline\'', ContentSecurityPolicy.NONCE] } } }))
    const plain = (await call(app, '/hello')).headers.get('content-security-policy')!
    expect(plain).toContain(';script-src \'self\';')
    expect(plain.split(';').find((directive) => directive.startsWith('script-src '))).not.toContain('unsafe-inline')
    const read = await call(app, '/nonce')
    const { first } = await read.web.json() as { first: string }
    expect(read.headers.get('content-security-policy')).toContain(`;script-src 'self' 'unsafe-inline' 'nonce-${first}';`)
  })

  test('a route override adds NONCE when the app CSP has none', async () => {
    const app = await listen(makeApp())
    const { headers, web } = await call(app, '/route-nonce')
    const { n } = await web.json() as { n: string }
    expect(n).toMatch(/^[A-Za-z0-9+/]{22}==$/)
    expect(headers.get('content-security-policy')).toContain(`;script-src 'self' 'nonce-${n}';`)
    // Other routes of the same app have no nonce.
    expect((await call(app, '/nonce')).response.cspNonce).toBeUndefined()
  })

  test('a route override that replaces script-src without NONCE: no nonce on that route', async () => {
    const { headers, web, response } = await call(await nonceApp(), '/drop-nonce')
    expect(await web.json()).toEqual({ n: null })
    expect(response.cspNonce).toBeUndefined()
    expect(headers.get('content-security-policy')).toContain(';script-src \'self\';')
    expect(headers.get('content-security-policy')).not.toContain('nonce-')
  })

  test('a route with contentSecurityPolicy: false in a NONCE app: no CSP, cspNonce undefined', async () => {
    const { headers, web } = await call(await nonceApp(), '/no-csp-nonce')
    expect(await web.json()).toEqual({ n: null })
    expect(headers.get('content-security-policy')).toBeNull()
    expect(headers.get('x-frame-options')).toBe('SAMEORIGIN')
  })

  test('Node transport: the nonce\'d CSP reaches writeHead and matches cspNonce', async () => {
    const app = await nonceApp()
    let captured: AsterResponse | undefined
    const heads: Array<Record<string, unknown>> = []
    const output = { writeHead: (_: number, headers: Record<string, unknown>) => { heads.push(headers) }, end: () => {}, removeHeader: () => {} }
    await driverOf(app).dispatch(makeRequest(app, '/nonce'), (r) => {
      captured = r
      return r.toServerResponse(output as unknown as ServerResponse)
    })
    const nonce = captured!.cspNonce!
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/)
    expect(String(heads[0]!['content-security-policy'])).toContain(`'nonce-${nonce}'`)
  })

  test('a streamed body that reads cspNonce only inside the stream still gets it in the header', async () => {
    const { headers, web } = await call(await nonceApp(), '/stream-nonce')
    const html = await web.text()
    const nonce = /nonce="([^"]+)"/.exec(html)?.[1]
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/)
    expect(headers.get('content-security-policy')).toContain(`'nonce-${nonce}'`)
  })

  test('a streamed body without NONCE in the policy gets no nonce', async () => {
    const { headers } = await call(await listen(makeApp()), '/stream-nonce')
    expect(headers.get('content-security-policy')).toBe(HELMET_V8['Content-Security-Policy']!)
  })

  test('.helmet(false): cspNonce is undefined and no CSP is sent, even with NONCE in the app policy', async () => {
    const { headers, web, response } = await call(await nonceApp(), '/off-nonce')
    expect(await web.json()).toEqual({ n: null })
    expect(response.cspNonce).toBeUndefined()
    expect(headers.get('content-security-policy')).toBeNull()
  })

  test('serializing the same response twice gives the same headers and nonce, keeping handler values', async () => {
    const app = await nonceApp()
    const { response, headers } = await call(app, '/own-nonce')
    const second = response.toResponse().headers
    const outgoing = response.getOutgoing().headers
    const nonce = response.cspNonce!
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/)
    for (const each of [second, outgoing]) {
      expect(each.get('content-security-policy')).toBe(headers.get('content-security-policy'))
      expect(each.get('x-frame-options')).toBe('DENY')
      expect([...each.entries()]).toEqual([...headers.entries()])
    }
    expect(headers.get('content-security-policy')).toContain(`'nonce-${nonce}'`)
    expect(headers.get('content-security-policy')!.match(/nonce-/g)).toHaveLength(1)
    // Handler wins on reserialization too: route '/own''s own CSP stays.
    const own = (await call(app, '/own')).response
    expect(own.toResponse().headers.get('content-security-policy')).toBe('default-src https:')
    expect(own.getOutgoing().headers.get('content-security-policy')).toBe('default-src https:')
  })
})

describe('helmet plugin: per-route', () => {
  test('.helmet(false) sends no security headers and keeps X-Powered-By', async () => {
    const app = await listen(makeApp())
    const { headers } = await call(app, '/off')
    expectNone(headers)
    expect(headers.get('x-powered-by')).toBe('x')
    const { removeHeader } = await callNode(app, '/off')
    expect(removeHeader).not.toHaveBeenCalled()
  })

  test('an override merges with the app config, also on a 422', async () => {
    const app = await listen(makeApp({ referrerPolicy: { policy: 'same-origin' } }))
    for (const init of [{}, { ...json, body: JSON.stringify({ name: 1 }) }]) {
      const { headers } = await call(app, '/custom', init)
      expect(headers.get('x-frame-options')).toBeNull()
      expect(headers.get('referrer-policy')).toBe('same-origin')
      expect(headers.get('content-security-policy')).toContain(';frame-ancestors \'none\';')
      expect(headers.get('content-security-policy')).toStartWith('default-src \'self\';')
    }
  })

  test('a route override also applies to a 500 thrown by that route', async () => {
    const app = await listen(makeApp())
    const custom = await call(app, '/custom-boom')
    expect(custom.status).toBe(500)
    expect(custom.headers.get('x-frame-options')).toBeNull()
    expect(custom.headers.get('x-content-type-options')).toBe('nosniff')
    expect(custom.headers.get('content-security-policy')).toBe(HELMET_V8['Content-Security-Policy']!)
    const off = await call(app, '/off-boom')
    expect(off.status).toBe(500)
    expectNone(off.headers)
  })

  test('a route added after listen() with invalid options logs once and uses the app policy', async () => {
    const app = await listen(makeApp())
    app.controller(new Method({ path: '/late' }).helmet({ referrerPolicy: { policy: 'nope' as 'origin' } }).handler(({ response }) => response.success({})))
    for (let i = 0; i < 2; i++) expectDefaults((await call(app, '/late')).headers)
    expect(error).toHaveBeenCalledTimes(1)
    expect(String(error.mock.calls[0]?.[0])).toContain('invalid route options')
  })

  test('a valid route added after listen() is compiled lazily and its warnings logged', async () => {
    const app = await listen(makeApp())
    app.controller(new Method({ path: '/late-ok' }).helmet({ contentSecurityPolicy: { reportOnly: true } }).handler(({ response }) => response.success({})))
    const { headers } = await call(app, '/late-ok')
    expect(headers.get('content-security-policy-report-only')).toBeString()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('reported nowhere'))
  })

  test('.helmet() rejects anything but false or an options object at route definition', () => {
    for (const value of [true, null, 'x', 1, []]) {
      expect(() => new Method({ path: '/x' }).helmet(value as never)).toThrow('.helmet() takes false or an options object')
    }
  })

  test('a non-object route value set via extend() after listen() is memoized: logged once, app policy used', async () => {
    const app = await listen(makeApp())
    app.controller(RouteInspector.extend(new Method({ path: '/late-true' }), { helmet: true as never }).handler(({ response }) => response.success({})))
    for (let i = 0; i < 3; i++) expectDefaults((await call(app, '/late-true')).headers)
    expect(error).toHaveBeenCalledTimes(1)
  })

  test('route policies compiled at listen() are reused: no recompilation per request', async () => {
    const app = await listen(makeApp())
    const forSpy = spyOn(HelmetPolicy, 'for')
    try {
      for (let i = 0; i < 2; i++) expect((await call(app, '/custom')).headers.get('x-frame-options')).toBeNull()
      // A single cache (the one in `HelmetPolicy.for`): always the same instance compiled at `listen()`.
      const results = forSpy.mock.results.map((result) => result.value as unknown)
      expect(results).toHaveLength(2)
      expect(results[0]).toBeInstanceOf(HelmetPolicy)
      expect(results[1]).toBe(results[0])
    } finally {
      forSpy.mockRestore()
    }
  })

  test('handle() ignores a missing router and a response from no helmet app', () => {
    const response = new AsterResponse().success({ ok: true })
    HelmetRuntime.handle({ router: undefined, response })
    const entry = { path: '/x', definition: { extensions: { helmet: { xFrameOptions: false } } } }
    HelmetRuntime.handle({ router: entry as never, response })
    expect(HelmetRuntime.policyOf(response)).toBeNull()
    expect(response.toResponse().headers.get('x-frame-options')).toBeNull()
    expect(response.toResponse().headers.get('x-content-type-options')).toBeNull()
  })

  test('HelmetPolicy.for caches per options object', () => {
    const app: HelmetOptions = {}
    const route: HelmetOptions = { xFrameOptions: false }
    expect(HelmetPolicy.for(app)).toBe(HelmetPolicy.for(app))
    expect(HelmetPolicy.for(app, route)).toBe(HelmetPolicy.for(app, route))
    expect(HelmetPolicy.for(app, route)).not.toBe(HelmetPolicy.for(app, { xFrameOptions: false }))
    expect(HelmetPolicy.for(app, false)).toBeNull()
    expect(HelmetPolicy.for(app, undefined)).toBe(HelmetPolicy.for(app))
  })

  test('decorations come from HelmetRuntime.DECORATIONS and are not options', async () => {
    expect(Object.keys(HelmetRuntime.DECORATIONS)).toEqual(['creator', 'version'])
    // If a decoration leaked into the options, `listen()` would fail with "unknown option".
    await expect(listen(makeApp())).resolves.toBeDefined()
  })
})

describe('helmet plugin: report-only per route', () => {
  test('a route of a reportOnly app can enforce its CSP (reportOnly: false or useDefaults: false)', async () => {
    const app = await listen(makeApp({ contentSecurityPolicy: { reportOnly: true, directives: { reportTo: ['csp'] } } }, {
      extra: [
        new Method({ path: '/enforce' }).helmet({ contentSecurityPolicy: { reportOnly: false } }).handler(({ response }) => response.success({ ok: true })),
        new Method({ path: '/strict' })
          .helmet({ contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ['\'none\''] } } })
          .handler(({ response }) => response.success({ ok: true }))
      ]
    }))
    const base = (await call(app, '/hello')).headers
    expect(base.get('content-security-policy')).toBeNull()
    expect(base.get('content-security-policy-report-only')).toContain(';report-to csp')

    const enforce = (await call(app, '/enforce')).headers
    expect(enforce.get('content-security-policy')).toContain(';report-to csp')
    expect(enforce.get('content-security-policy-report-only')).toBeNull()

    const strict = (await call(app, '/strict')).headers
    expect(strict.get('content-security-policy')).toBe('default-src \'none\'')
    expect(strict.get('content-security-policy-report-only')).toBeNull()
  })
})
