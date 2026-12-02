import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'crypto'
import { EventEmitter } from 'events'
import express from 'express'
import fastify from 'fastify'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { gzipSync } from 'zlib'
import { AsterFlow, Logger, type LogDetails, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { Adapter } from '../packages/adapter/src/controllers/Adapter'
import { Runtime } from '../packages/adapter/src/types/adapter'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { Method, RouteInspector } from '../packages/router/src/index'
import { ClientAbort } from '../plugins/http-proxy/src/controllers/ClientAbort'
import { ForwardedHeaders } from '../plugins/http-proxy/src/controllers/ForwardedHeaders'
import { HopByHop } from '../plugins/http-proxy/src/controllers/HopByHop'
import { HttpProxy } from '../plugins/http-proxy/src/controllers/HttpProxy'
import { ProxyRouter } from '../plugins/http-proxy/src/controllers/ProxyRouter'
import * as publicApi from '../plugins/http-proxy/src/index'
import defaultExport, {
  ProxyError,
  ProxyErrorCodes,
  httpProxyPlugin,
  type HttpProxyConfig,
  type ProxyLogger,
  type ProxyRequest
} from '../plugins/http-proxy/src/index'

/** Log lines from all loggers (children included). */
const logLines: string[] = []

class QuietLogger extends Logger {
  protected override write(level: LogLevel, message: string, details?: LogDetails): void {
    logLines.push(`${level}:${message}:${JSON.stringify(details ?? {})}`)
  }
}

interface Echo {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  body: string
  sha?: string
}

/** Upstream events observed by the disconnection tests. */
const events = new EventEmitter()
const seenEvents = new Set<string>()
let upstreamRequests = 0

function emit(name: string): void {
  seenEvents.add(name)
  events.emit(name)
}

/** Resolves when the upstream emits `name` (the test timeout is the limit). */
function waitFor(name: string): Promise<void> {
  if (seenEvents.has(name)) return Promise.resolve()
  return new Promise((resolve) => events.once(name, () => resolve()))
}

async function upstreamHandler(req: IncomingMessage, res: ServerResponse) {
  upstreamRequests++
  const url = (req.url ?? '/').replace(/^\/base/, '')
  if (url.startsWith('/redirect-relative')) {
    res.writeHead(301, { location: '/base/login', 'content-location': '/base' })
    return res.end()
  }
  if (url.startsWith('/redirect')) {
    res.writeHead(302, { location: `http://127.0.0.1:${upstreamPort}/base/login?x=1`, 'content-location': '/relative' })
    return res.end()
  }
  if (url.startsWith('/slow-headers')) {
    const timer = setTimeout(() => res.end('late'), 2000)
    timer.unref()
    req.on('close', () => {
      clearTimeout(timer)
      emit('slow-headers:close')
    })
    emit('slow-headers:arrived')
    return
  }
  if (url.startsWith('/dup-cookies')) {
    res.setHeader('set-cookie', ['sid=1; Path=/a', 'sid=2; Path=/b', 'other=3; Path=/; HttpOnly'])
    return res.end('ok')
  }
  if (url.startsWith('/cookies')) {
    res.setHeader('set-cookie', ['a=1; Path=/', 'b=2; HttpOnly', 'flag'])
    return res.end('ok')
  }
  if (url.startsWith('/chunked')) {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.write('chunk1')
    // The second chunk is only sent when the test signals it read the first.
    await waitFor('chunked:continue')
    return res.end('chunk2')
  }
  if (url.startsWith('/endless')) {
    res.writeHead(200, { 'content-type': 'text/plain' })
    const timer = setInterval(() => res.write('x'.repeat(1024)), 10)
    res.on('close', () => {
      clearInterval(timer)
      emit('endless:close')
    })
    return
  }
  if (url.startsWith('/gzip')) {
    res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip', 'x-ae': String(req.headers['accept-encoding']) })
    return res.end(gzipSync('plain text'))
  }
  if (url.startsWith('/custom-encoding')) {
    res.writeHead(200, { 'content-encoding': 'x-custom', 'content-length': '3' })
    return res.end('abc')
  }
  if (url.startsWith('/204')) {
    res.writeHead(204, { 'x-empty': 'yes' })
    return res.end()
  }
  if (url.startsWith('/304')) {
    res.writeHead(304, { etag: '"v1"' })
    return res.end()
  }
  if (url.startsWith('/hop')) {
    res.writeHead(200, { connection: 'x-secret', 'x-secret': '1', 'keep-alive': 'timeout=5', 'proxy-authenticate': 'Basic', 'x-keep': 'yes', 'content-type': 'text/plain' })
    return res.end('hop')
  }
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const body = Buffer.concat(chunks)
  const echo: Echo = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: body.length > 4096 ? '' : body.toString(), sha: createHash('sha256').update(body).digest('hex') }
  res.writeHead(200, { 'content-type': 'application/json', 'x-upstream': 'yes', server: 'upstream' })
  res.end(req.method === 'HEAD' ? undefined : JSON.stringify(echo))
}

let upstream: Server
let upstreamPort = 0
let upstreamUrl = ''

beforeAll(async () => {
  upstream = createServer((req, res) => { void upstreamHandler(req, res) })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  upstreamPort = (upstream.address() as AddressInfo).port
  upstreamUrl = `http://127.0.0.1:${upstreamPort}`
})

afterAll(() => {
  upstream.closeAllConnections()
  upstream.close()
})

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn()
  seenEvents.clear()
  events.removeAllListeners()
  logLines.length = 0
})

interface LooseApp {
  listen(...args: unknown[]): Promise<void>
  close(options?: { force?: boolean }): Promise<void>
  controller(route: unknown): LooseApp
  driver: Adapter<Runtime.Node>
}

/** Boots a real app with the plugin and returns the base URL. */
async function proxyApp(config: HttpProxyConfig, ...routes: unknown[]): Promise<{ url: string }> {
  const app = new AsterFlow({ driver: adapters.node, logger: new QuietLogger(), maxBodyBytes: Infinity }).use(httpProxyPlugin, config) as unknown as LooseApp
  for (const route of routes) app.controller(route)
  await app.listen({ port: 0, host: '127.0.0.1' })
  cleanup.push(() => app.close({ force: true }))
  const server = app.driver.server as unknown as Server
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

const DUP_COOKIES = ['sid=1; Path=/a', 'sid=2; Path=/b', 'other=3; Path=/; HttpOnly']

const json = async (res: Response) => (await res.json()) as Echo
const silent: ProxyLogger = { debug: () => {}, warn: () => {}, error: () => {} }

describe('module', () => {
  test('only the plugin and its error are exported', () => {
    expect(Object.keys(publicApi).sort()).toEqual(['ProxyError', 'ProxyErrorCodes', 'default', 'httpProxyPlugin'])
  })

  test('default export is the plugin', () => {
    expect(defaultExport).toBe(httpProxyPlugin)
    expect(httpProxyPlugin.name).toBe('http-proxy')
  })
})

describe('route extension', () => {
  test('.proxy() stores the normalized target through RouteInspector', () => {
    expect(RouteInspector.inspect(new Method().proxy('http://u')).extensions.proxy).toEqual({ target: 'http://u' })
    expect(RouteInspector.inspect(new Method().type(Method.POST).proxy({ target: 'http://u', changeOrigin: true })).extensions.proxy).toEqual({ target: 'http://u', changeOrigin: true })
  })
})

describe('HopByHop', () => {
  test('strips Connection, listed and fixed hop-by-hop headers', () => {
    const headers = HopByHop.strip(new Headers({
      connection: 'keep-alive, X-Drop, , x-other', 'x-drop': '1', 'x-other': '2', 'keep-alive': 'a', te: 'trailers', trailer: 'x', upgrade: 'h2c',
      'transfer-encoding': 'chunked', 'proxy-authorization': 'Basic', 'proxy-connection': 'close', 'proxy-foo': '1', 'x-keep': 'ok'
    }))
    expect([...headers.keys()]).toEqual(['x-keep'])
    expect([...HopByHop.strip(new Headers({ a: '1' })).keys()]).toEqual(['a'])
    expect(HopByHop.HEADERS.has('upgrade')).toBe(true)
  })
})

describe('ForwardedHeaders', () => {
  test('node quoting and token quoting', () => {
    expect(ForwardedHeaders.node('::1')).toBe('"[::1]"')
    expect(ForwardedHeaders.node('10.0.0.1')).toBe('10.0.0.1')
    expect(ForwardedHeaders.node(undefined)).toBe('unknown')
    expect(ForwardedHeaders.node('')).toBe('unknown')
    expect(ForwardedHeaders.quote('example.com')).toBe('example.com')
    expect(ForwardedHeaders.quote('a:80"\\')).toBe('"a:80\\"\\\\"')
  })

  test('appends to existing headers and strips untrusted ones', () => {
    const headers = new Headers({ 'x-forwarded-for': '1.2.3.4', forwarded: 'for=1.2.3.4' })
    ForwardedHeaders.applyXForwarded(headers, { ip: '::1', proto: 'http', host: 'h:1' })
    ForwardedHeaders.applyForwarded(headers, { ip: '::1', proto: 'http', host: 'h:1' })
    expect(headers.get('x-forwarded-for')).toBe('1.2.3.4, ::1')
    expect(headers.get('forwarded')).toBe('for=1.2.3.4, for="[::1]";proto=http;host="h:1"')
    const empty = new Headers()
    ForwardedHeaders.applyXForwarded(empty, { ip: undefined, proto: 'https', host: undefined })
    ForwardedHeaders.applyForwarded(empty, { ip: undefined, proto: 'https', host: undefined })
    expect(Object.fromEntries(empty)).toEqual({ 'x-forwarded-proto': 'https', forwarded: 'for=unknown;proto=https' })
    const spoofed = new Headers({ 'x-forwarded-for': '6.6.6.6', 'x-forwarded-host': 'h', 'x-forwarded-proto': 'https', 'x-forwarded-port': '1', forwarded: 'for=6.6.6.6', keep: '1' })
    expect([...ForwardedHeaders.strip(spoofed).keys()]).toEqual(['keep'])
  })
})

describe('ProxyRouter', () => {
  test('longest prefix on segment boundary', () => {
    const router = new ProxyRouter({ routes: { 'api/': 'http://a', '/api/v2': { target: 'http://b' }, '/': 'http://root', '/keep': { target: 'http://k', stripPrefix: false } } })
    expect(router.entries.map((e) => e.prefix)).toEqual(['/api/v2', '/keep', '/api', '/'])
    expect(router.match('/api/v2/x')).toMatchObject({ prefix: '/api/v2', rest: '/x', stripped: '/api/v2' })
    expect(router.match('/api')).toMatchObject({ prefix: '/api', rest: '' })
    expect(router.match('/apix')).toMatchObject({ prefix: '/', rest: '/apix' })
    expect(router.match('/apix')?.stripped).toBeUndefined()
    expect(router.match('/keep/a')).toMatchObject({ prefix: '/keep', rest: '/keep/a' })
    expect(router.match('/keep/a')?.stripped).toBeUndefined()
    expect(new ProxyRouter({}).match('/x')).toBeUndefined()
    expect(ProxyRouter.normalize('///')).toBe('/')
  })

  test('mayMatch is a cheap raw-path pre-check; resolvePath normalizes only candidates', () => {
    const router = new ProxyRouter({ routes: { '/api': 'http://a', '/v2/x': 'http://b' } })
    expect(router.mayMatch('/api')).toBe(true)
    expect(router.mayMatch('/api/x')).toBe(true)
    expect(router.mayMatch('/v2/x/y')).toBe(true)
    expect(router.mayMatch('/apix')).toBe(false)
    expect(router.mayMatch('/other')).toBe(false)
    expect(router.mayMatch('/x/../api')).toBe(true)
    expect(router.mayMatch('/x/%2E%2E/api')).toBe(true)
    expect(router.mayMatch('/x\\..\\api')).toBe(true)
    expect(router.mayMatch('/static/app.js')).toBe(false)
    expect(router.mayMatch('/favicon.ico')).toBe(false)
    expect(router.mayMatch('/a..b/c.')).toBe(false)
    expect(ProxyRouter.resolvePath('/static/app.js')).toBe('/static/app.js')
    expect(new ProxyRouter({}).mayMatch('/api')).toBe(false)
    expect(new ProxyRouter({ routes: { '/': 'http://a' } }).mayMatch('/anything')).toBe(true)
    expect(ProxyRouter.resolvePath('/a/b')).toBe('/a/b')
    expect(ProxyRouter.resolvePath('/x/../api/y')).toBe('/api/y')
    expect(ProxyRouter.resolvePath('rel')).toBe('/rel')
  })

  test('an option set to undefined keeps the value of defaults', () => {
    const router = new ProxyRouter({ defaults: { xForwarded: false, changeOrigin: true, timeout: 200, maxBodyBytes: 5 } })
    const { options } = router.create({ target: 'http://a', xForwarded: undefined, changeOrigin: undefined, timeout: undefined, maxBodyBytes: 9 })
    expect(options).toEqual({ target: 'http://a', xForwarded: false, changeOrigin: true, timeout: 200, maxBodyBytes: 9 })
  })

  test('invalid fixed targets and rewrite regexes throw at construction', () => {
    expect(() => new ProxyRouter({ routes: { '/a': 'http://' } })).toThrow('Invalid proxy target')
    expect(() => new ProxyRouter({ routes: { '/a': 'file:///etc/passwd' } })).toThrow('it must be an absolute http:// or https:// URL')
    expect(() => new ProxyRouter({ routes: { '/a': { target: 'http://a', rewrite: { '(': '/' } } } })).toThrow()
    expect(() => new ProxyRouter({}).forRoute({ target: 'not a url' })).toThrow('Invalid proxy target')
  })

  test('dot segments are resolved before matching', () => {
    expect(ProxyRouter.normalizePath('/api/../internal')).toBe('/internal')
    expect(ProxyRouter.normalizePath('/api/%2e%2e/internal')).toBe('/internal')
    expect(ProxyRouter.normalizePath('/api/%2E%2E/%2e/x')).toBe('/x')
    expect(ProxyRouter.normalizePath('//evil.example/x')).toBe('//evil.example/x')
    expect(ProxyRouter.normalizePath('rel')).toBe('/rel')
    const router = new ProxyRouter({ routes: { '/api': 'http://a' } })
    expect(router.match(ProxyRouter.normalizePath('/api/../internal'))).toBeUndefined()
    expect(router.match(ProxyRouter.normalizePath('/api/%2e%2e/x'))).toBeUndefined()
  })

  test('defaults are merged once; route proxies are cached per extension object', () => {
    const router = new ProxyRouter({ routes: { '/a': 'http://a' }, defaults: { stripPrefix: false, timeout: 5 } }, silent)
    const [entry] = router.entries
    expect(entry?.proxy.options).toEqual({ stripPrefix: false, timeout: 5, target: 'http://a' })
    expect(entry?.proxy.logger).toBe(silent)
    const options = { target: 'http://r' }
    expect(router.forRoute(options)).toBe(router.forRoute(options))
    expect(router.forRoute({ target: 'http://r' })).not.toBe(router.forRoute(options))
  })
})

/** Fake request (raw = Fetch `Request`) for unit tests. */
function fakeRequest(path: string, init: { method?: string, headers?: Record<string, string | string[]>, body?: unknown, stream?: ReadableStream<Uint8Array> | null, ip?: string, signal?: AbortSignal } = {}): ProxyRequest {
  const raw = new globalThis.Request(`http://client.test${path}`, { signal: init.signal })
  return new Request(raw as never, {
    getBody: () => init.body,
    getBodyStream: () => init.stream ?? null,
    getIp: () => init.ip,
    ...(init.signal ? { getSignal: () => init.signal! } : {}),
    getHeaders: () => (init.headers ?? {}) as Record<string, string>,
    getMethod: () => init.method ?? 'GET',
    getPathname: () => path
  }) as unknown as ProxyRequest
}

describe('HttpProxy units', () => {
  test('repeated request headers (arrays) are forwarded, not dropped', () => {
    const proxy = new HttpProxy({ target: 'http://up.test' })
    const request = fakeRequest('/', { headers: { host: 'client.test', 'x-multi': ['a', 'b'] } })
    const headers = proxy.requestHeaders(request, proxy.resolveTarget(request))
    expect(headers.get('x-multi')).toBe('a, b')
  })

  test('hook results are re-sanitized: framing and hop-by-hop belong to the proxy', () => {
    const request = HttpProxy.sanitizeRequestHeaders(new Headers({ connection: 'x-a', 'x-a': '1', 'transfer-encoding': 'chunked', 'content-length': '5', expect: '100-continue', host: 'h.test', 'x-forwarded-for': '1.2.3.4' }))
    expect([...request.keys()].sort()).toEqual(['host', 'x-forwarded-for'])
    const response = HttpProxy.sanitizeResponseHeaders(new Headers({ upgrade: 'h2c', 'transfer-encoding': 'chunked', 'content-length': '5', 'x-keep': '1' }))
    expect([...response.keys()]).toEqual(['x-keep'])
  })

  test('default logger is a silent no-op', () => {
    const proxy = new HttpProxy({ target: 'http://up.test' })
    expect(proxy.logger.debug('d')).toBeUndefined()
    expect(proxy.logger.warn('w')).toBeUndefined()
    expect(proxy.logger.error('e')).toBeUndefined()
  })

  test('HopByHop and ForwardedHeaders helpers', () => {
    const hop = HopByHop.strip(new Headers({ connection: 'X-A, , keep-alive', 'x-a': '1', 'proxy-foo': '1', te: 'trailers', 'x-keep': '1' }))
    expect([...hop.keys()]).toEqual(['x-keep'])
    expect([...HopByHop.strip(new Headers({ 'x-b': '1' })).keys()]).toEqual(['x-b'])
    const fwd = ForwardedHeaders.strip(new Headers({ forwarded: 'for=1', 'x-forwarded-port': '1', 'x-other': '1' }))
    expect([...fwd.keys()]).toEqual(['x-other'])
    const headers = new Headers({ 'x-forwarded-for': '1.1.1.1', forwarded: 'for=1.1.1.1' })
    ForwardedHeaders.applyXForwarded(headers, { ip: '::1', proto: 'http', host: 'a b' })
    ForwardedHeaders.applyForwarded(headers, { ip: '::1', proto: 'http', host: 'a"b' })
    expect(headers.get('x-forwarded-for')).toBe('1.1.1.1, ::1')
    expect(headers.get('forwarded')).toBe('for=1.1.1.1, for="[::1]";proto=http;host="a\\"b"')
    // Values that are already there came from a trusted proxy.
    ForwardedHeaders.applyXForwarded(headers, { ip: undefined, proto: 'https', host: undefined })
    expect(headers.get('x-forwarded-proto')).toBe('http')
    expect(ForwardedHeaders.node('')).toBe('unknown')
    expect(ForwardedHeaders.quote('tok')).toBe('tok')
    expect(HopByHop.HEADERS.has('te')).toBe(true)
    expect(ForwardedHeaders.NAMES).toContain('forwarded')
    // Private constructors: covered via Reflect (static-only classes).
    expect(Reflect.construct(HopByHop, [])).toBeInstanceOf(HopByHop)
    expect(Reflect.construct(ForwardedHeaders, [])).toBeInstanceOf(ForwardedHeaders)
  })

  test('buildUrl joins base path, keeps query, never changes origin', () => {
    const proxy = new HttpProxy({ target: 'http://up.test/base/' })
    const target = proxy.resolveTarget(fakeRequest('/'))
    expect(target.href).toBe('http://up.test/base')
    expect(proxy.buildUrl(fakeRequest('/'), target, { rest: '/x', search: '?a=1&b' }).href).toBe('http://up.test/base/x?a=1&b')
    expect(proxy.buildUrl(fakeRequest('/'), target, { rest: '//evil.com/x' }).href).toBe('http://up.test/base//evil.com/x')
    expect(proxy.buildUrl(fakeRequest('/'), target, { rest: '' }).href).toBe('http://up.test/base')
    expect(() => proxy.buildUrl(fakeRequest('/'), target, { rest: '/../admin' })).toThrow(ProxyError)
    const bare = new HttpProxy({ target: 'http://up.test', rewrite: () => 'no-slash' })
    expect(bare.buildUrl(fakeRequest('/'), bare.resolveTarget(fakeRequest('/')), { rest: '/x' }).href).toBe('http://up.test/no-slash')
    const root = new HttpProxy({ target: 'http://up.test' })
    expect(root.buildUrl(fakeRequest('/'), root.resolveTarget(fakeRequest('/')), { rest: '' }).href).toBe('http://up.test/')
    // Even without a base path, a rewrite with `..`/`%2e%2e` does not escape the scope.
    const escaping = new HttpProxy({ target: 'http://up.test', rewrite: { '^/x': '/api/%2e%2e/internal' } })
    expect(() => escaping.buildUrl(fakeRequest('/'), new URL('http://up.test'), { rest: '/x' })).toThrow('escapes the target')
    expect(() => root.buildUrl(fakeRequest('/'), new URL('http://up.test'), { rest: '/a/..' })).toThrow('escapes the target')
    // `\\` becomes `/` in the `pathname` setter: '/x\\..\\..\\admin' would escape /base.
    const backslash = new HttpProxy({ target: 'http://up.test/base', rewrite: () => '/x\\..\\..\\admin' })
    expect(() => backslash.buildUrl(fakeRequest('/'), target, { rest: '/x' })).toThrow('escapes the target')
  })

  test('onRequest builds the router when beforeInitialize did not run', async () => {
    const handler = httpProxyPlugin.hooks.onRequest[0]?.handler as unknown as (args: Record<string, unknown>) => Promise<unknown>
    const context: HttpProxyConfig = { routes: { '/api': { target: upstreamUrl } }, defaults: {} }
    const seen: ProxyRouter[] = []
    const original = ProxyRouter.prototype.mayMatch
    ProxyRouter.prototype.mayMatch = function (this: ProxyRouter, path: string) {
      seen.push(this)
      return Reflect.apply(original, this, [path]) as boolean
    }
    try {
      const call = (path: string) => handler!({ request: fakeRequest(path), response: new AsterResponse(), router: undefined, context, logger: new QuietLogger() })
      const first = await call('/api/echo') as AsterResponse
      expect(first).toBeInstanceOf(AsterResponse)
      expect(first.getOutgoing().status).toBe(200)
      const echo = await new Response(first.getOutgoing().body as ReadableStream).json() as Echo
      expect(echo.url).toBe('/echo')
      // Same context: the fallback router is cached and reused.
      expect(await call('/nothing')).toBeUndefined()
      expect(seen).toHaveLength(2)
      expect(seen[1]).toBe(seen[0]!)
    } finally {
      ProxyRouter.prototype.mayMatch = original
    }
  })

  test('rewritePath with a precompiled record and a function', () => {
    const record = new HttpProxy({ target: 'http://u', rewrite: { '^/old': '/new', '^/x': '/y' } })
    expect(record.rewritePath('/old/a', fakeRequest('/'))).toBe('/new/a')
    expect(record.rewritePath('/x/a', fakeRequest('/'))).toBe('/y/a')
    expect(record.rewritePath('/zzz', fakeRequest('/'))).toBe('/zzz')
    const fn = new HttpProxy({ target: 'http://u', rewrite: (path, req) => `${path}-${req.getMethod()}` })
    expect(fn.rewritePath('/a', fakeRequest('/'))).toBe('/a-GET')
    expect(new HttpProxy({ target: 'http://u' }).rewritePath('/a', fakeRequest('/'))).toBe('/a')
  })

  test('resolveTarget validates protocol, URL and allowedHosts (fail closed)', () => {
    expect(() => new HttpProxy({ target: 'not a url' })).toThrow('Invalid proxy target')
    expect(() => new HttpProxy({ target: 'file:///etc/passwd' })).toThrow('it must be an absolute http:// or https:// URL')
    const dynamic = new HttpProxy({ target: (req) => `http://${req.getHeaders()['x-to']}`, allowedHosts: ['OK.test', 'port.test:80', 'bad host['] })
    const to = (host: string) => dynamic.resolveTarget(fakeRequest('/', { headers: { 'x-to': host } }))
    expect(to('ok.test:9').host).toBe('ok.test:9')
    expect(to('Ok.Test').host).toBe('ok.test')
    expect(to('port.test').host).toBe('port.test')
    expect(to('port.test:80').host).toBe('port.test')
    expect(() => to('port.test:81')).toThrow('host not allowed')
    for (const host of ['evil.test', 'evil-ok.test', 'sub.ok.test', 'ok.test.evil.test', 'evil-port.test:80']) expect(() => to(host)).toThrow('host not allowed')
    expect(() => new HttpProxy({ target: () => 'ftp://ok.test', allowedHosts: ['ok.test'] }).resolveTarget(fakeRequest('/'))).toThrow('protocol not allowed')
    expect(new HttpProxy({ target: new URL('https://u.test') }).resolveTarget(fakeRequest('/')).protocol).toBe('https:')
    expect(() => new HttpProxy({ target: () => 'http://169.254.169.254' }).resolveTarget(fakeRequest('/'))).toThrow('host not allowed')
    expect(new HttpProxy({ target: () => 'http://any.test', allowAnyHost: true }).resolveTarget(fakeRequest('/')).host).toBe('any.test')
    expect(() => new HttpProxy({ target: () => 'http://any.test', allowAnyHost: true, allowedHosts: [] }).resolveTarget(fakeRequest('/'))).toThrow('host not allowed')
    expect(HttpProxy.hostMatches('[::1]:8080', new URL('http://[::1]:8080'))).toBe(true)
  })

  test('requestBody: no body on GET, stream first, getBody fallback by type', async () => {
    const proxy = new HttpProxy({ target: 'http://u' })
    const post = (body: unknown) => fakeRequest('/', { method: 'POST', body, headers: { 'content-length': '9' } })
    const headers = new Headers()
    expect(await proxy.requestBody(fakeRequest('/', { method: 'head', body: 'x' }), headers)).toBeUndefined()
    const streamed = (framing: Record<string, string>) => proxy.requestBody(fakeRequest('/', { method: 'POST', stream: new ReadableStream<Uint8Array>(), headers: framing }), headers)
    expect(await streamed({ 'content-length': '5' })).toBeInstanceOf(ReadableStream)
    expect(await streamed({ 'transfer-encoding': 'chunked' })).toBeInstanceOf(ReadableStream)
    // The adapter offers a stream for every request: without framing the client sent no body.
    expect(await streamed({})).toBeUndefined()
    expect(await streamed({ 'content-length': '0' })).toBeUndefined()
    expect(await proxy.requestBody(fakeRequest('/', { method: 'DELETE', body: {} }), headers)).toBeUndefined()
    expect(await proxy.requestBody(post(undefined), headers)).toBeUndefined()
    expect(await proxy.requestBody(post(null), headers)).toBeUndefined()
    expect(await proxy.requestBody(post('txt'), headers)).toBe('txt')
    const bytes = new Uint8Array([1])
    expect(await proxy.requestBody(post(bytes), headers)).toBe(bytes)
    const buffer = new ArrayBuffer(2)
    expect(await proxy.requestBody(post(buffer), headers)).toBe(buffer)
    const blob = new Blob(['b'])
    expect(await proxy.requestBody(post(blob), headers)).toBe(blob)
    expect(headers.has('content-type')).toBe(false)

    const form = new FormData()
    form.set('a', '1')
    const multipart = new Headers({ 'content-type': 'multipart/form-data; boundary=old' })
    expect(await proxy.requestBody(post(form), multipart)).toBe(form)
    expect(multipart.has('content-type')).toBe(false)
    const params = new URLSearchParams('a=1')
    const urlencoded = new Headers({ 'content-type': 'application/x-www-form-urlencoded' })
    expect(await proxy.requestBody(post(params), urlencoded)).toBe(params)
    expect(urlencoded.has('content-type')).toBe(false)

    expect(await proxy.requestBody(post({ a: 1 }), headers)).toBe('{"a":1}')
    expect(headers.get('content-type')).toBe('application/json')
    const vendor = new Headers({ 'content-type': 'application/vnd.x+json; charset=utf-8' })
    expect(await proxy.requestBody(post({ a: 1 }), vendor)).toBe('{"a":1}')
    expect(vendor.get('content-type')).toBe('application/vnd.x+json; charset=utf-8')
    const parsedForm = new Headers({ 'content-type': 'application/x-www-form-urlencoded' })
    const failure = proxy.requestBody(post({ a: '1' }), parsedForm)
    await expect(failure).rejects.toThrow('already consumed')
    await expect(failure).rejects.toMatchObject({ status: 500, code: ProxyErrorCodes.BODY_CONSUMED })
  })

  test('rewriteLocation: absolute and absolute-path values on the target', () => {
    const proxy = new HttpProxy({ target: 'http://up.test/base' })
    const target = new URL('http://up.test/base')
    const client = proxy.clientOrigin(fakeRequest('/', { headers: { host: 'proxy.test' } }))
    expect(proxy.rewriteLocation('http://up.test/base/a?q#h', target, client, { prefix: '/api', rest: '' })).toBe('http://proxy.test/api/a?q#h')
    expect(proxy.rewriteLocation('http://up.test/base', target, client, { prefix: '/', rest: '' })).toBe('http://proxy.test')
    expect(proxy.rewriteLocation('http://up.test/other', target, client, { rest: '' })).toBe('http://up.test/other')
    expect(proxy.rewriteLocation('http://elsewhere.test/base', target, client, { rest: '' })).toBe('http://elsewhere.test/base')
    expect(proxy.rewriteLocation('/relative', target, client, { rest: '' })).toBe('/relative')
    expect(proxy.rewriteLocation('/base/login?x=1', target, client, { prefix: '/api', rest: '' })).toBe('/api/login?x=1')
    expect(proxy.rewriteLocation('/base', target, client, { rest: '' })).toBe('/')
    expect(proxy.rewriteLocation('//elsewhere.test/base/x', target, client, { prefix: '/api', rest: '' })).toBe('//elsewhere.test/base/x')
    expect(proxy.rewriteLocation('http://[bad', target, client, { rest: '' })).toBe('http://[bad')
    expect(proxy.rewriteLocation('relative', target, client, { rest: '' })).toBe('relative')
    const root = new HttpProxy({ target: 'http://up.test' })
    expect(root.rewriteLocation('http://up.test/api/x', new URL('http://up.test'), client, { rest: '' })).toBe('http://proxy.test/api/x')
    const hostless = proxy.clientOrigin(fakeRequest('/'))
    expect(hostless).toBeUndefined()
    // `/base` is the scope of the target: a longer segment is another application.
    expect(proxy.rewriteLocation('http://up.test/base2/a', target, client, { prefix: '/api', rest: '' })).toBe('http://up.test/base2/a')
    expect(proxy.rewriteLocation('/base2/a', target, client, { prefix: '/api', rest: '' })).toBe('/base2/a')
    expect(proxy.rewriteLocation('http://up.test/base/a', target, hostless, { rest: '' })).toBe('http://up.test/base/a')
    expect(proxy.rewriteLocation('/base/a', target, hostless, { prefix: '/p', rest: '' })).toBe('/p/a')
  })

  test('requestLength drops Content-Length when Transfer-Encoding is present', () => {
    const fake = (headers: Record<string, string>) => ({ getHeaders: () => headers }) as unknown as ProxyRequest
    const stream = new ReadableStream()
    expect(HttpProxy.requestLength(fake({ 'content-length': '5' }), stream)).toBe('5')
    expect(HttpProxy.requestLength(fake({ 'content-length': '5', 'transfer-encoding': 'chunked' }), stream)).toBeUndefined()
    expect(HttpProxy.requestLength(fake({ 'content-length': '5' }), 'x')).toBeUndefined()
  })

  test('contentLength accepts only a single integer', () => {
    expect(HttpProxy.contentLength(new Headers({ 'content-length': '10' }))).toBe(10)
    expect(HttpProxy.contentLength(new Headers({ 'content-length': '10, 10' }))).toBeUndefined()
    expect(HttpProxy.contentLength(new Headers({ 'content-length': 'abc' }))).toBeUndefined()
    expect(HttpProxy.contentLength(new Headers())).toBeUndefined()
  })

  test('relay calls finish on end, error, cancel and null body', async () => {
    let finished = 0
    const finish = () => { finished++ }
    expect(await new Response(HttpProxy.relay(null, finish)).text()).toBe('')
    expect(await new Response(HttpProxy.relay(new Response('abc').body, finish)).text()).toBe('abc')
    const failing = new ReadableStream<Uint8Array>({ pull: (c) => c.error(new Error('boom')) })
    await expect(new Response(HttpProxy.relay(failing, finish)).text()).rejects.toThrow('boom')
    await HttpProxy.relay(new Response('abc').body, finish).cancel('bye')
    expect(finished).toBe(4)
    expect(HttpProxy.isDecoded(new Headers({ 'content-encoding': 'br' }))).toBe(true)
    expect(HttpProxy.isDecoded(new Headers())).toBe(false)
  })

  test('ProxyError.toResponse uses the standard error body', () => {
    const response = new ProxyError(504, ProxyErrorCodes.GATEWAY_TIMEOUT, 'late', { a: 1 }).toResponse(new AsterResponse())
    const outgoing = response.getOutgoing()
    expect(outgoing.status).toBe(504)
    expect(JSON.parse(outgoing.body as string)).toEqual({ error: 'HTTP_504', code: 'PROXY_GATEWAY_TIMEOUT', message: 'late', details: { a: 1 } })
    expect(new ClientAbort()).toMatchObject({ name: 'ClientAbort', message: 'Client disconnected' })
  })
})

describe('client origin', () => {
  const origin = (headers: Record<string, string>, options: Partial<HttpProxyConfig['defaults']> = {}) => new HttpProxy({ target: 'http://u', ...options }).clientOrigin(fakeRequest('/', { headers }))?.origin

  test('uses Host, and the forwarded values only when trusted', () => {
    const headers = { host: 'inner:8080', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'public.example' }
    expect(origin(headers)).toBe('http://inner:8080')
    expect(origin(headers, { trustForwarded: true })).toBe('https://public.example')
    expect(origin({})).toBeUndefined()
  })

  test('without a valid Host the forwarding headers carry only the address', () => {
    const proxy = new HttpProxy({ target: 'http://u.test', forwarded: true })
    const headers = proxy.requestHeaders(fakeRequest('/', { ip: '10.0.0.1' }), new URL('http://u.test'))
    expect(Object.fromEntries(headers)).toEqual({ 'accept-encoding': 'identity', forwarded: 'for=10.0.0.1', 'x-forwarded-for': '10.0.0.1' })
  })
})

describe('HttpProxy.forward units', () => {
  test('every upstream Set-Cookie line lands in getHeaderLines, in order', async () => {
    const proxy = new HttpProxy({ target: upstreamUrl }, silent)
    const response = await proxy.forward(fakeRequest('/dup-cookies'), new AsterResponse(), { rest: '/dup-cookies' })
    expect(response.getHeaderLines('set-cookie')).toEqual(DUP_COOKIES)
    await (response.getOutgoing().body as ReadableStream).cancel()
  })
})

describe('client abort through request.signal', () => {
  test('an already-aborted signal answers 499 without fetching', async () => {
    const proxy = new HttpProxy({ target: upstreamUrl }, silent)
    const before = upstreamRequests
    const response = await proxy.forward(fakeRequest('/x', { signal: AbortSignal.abort() }), new AsterResponse(), { rest: '/x' })
    expect(response.getOutgoing().status).toBe(499)
    expect(upstreamRequests).toBe(before)
  })

  test('aborting the signal while waiting for headers cancels the upstream request', async () => {
    const proxy = new HttpProxy({ target: upstreamUrl }, silent)
    const controller = new AbortController()
    const pending = proxy.forward(fakeRequest('/slow-headers', { signal: controller.signal }), new AsterResponse(), { rest: '/slow-headers' })
    await waitFor('slow-headers:arrived')
    controller.abort()
    expect((await pending).getOutgoing().status).toBe(499)
    await waitFor('slow-headers:close')
  })
})

describe('plugin over a real Node app', () => {
  test('prefix map strips the prefix, keeps query, drops spoofed forwarding headers', async () => {
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl } })
    const res = await fetch(`${url}/api/users?x=1`, { headers: { 'x-forwarded-for': '1.2.3.4', 'x-forwarded-host': 'evil', forwarded: 'for=1.2.3.4', 'x-custom': 'c' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('x-upstream')).toBe('yes')
    const echo = await json(res)
    expect(echo.url).toBe('/users?x=1')
    expect(echo.headers['x-custom']).toBe('c')
    expect(echo.headers['x-forwarded-for']).toMatch(/^(::ffff:)?127\.0\.0\.1$/)
    expect(echo.headers['x-forwarded-proto']).toBe('http')
    expect(echo.headers['x-forwarded-host']).toBe(new URL(url).host)
    expect(echo.headers.host).toBe(new URL(url).host)
    expect(echo.headers['accept-encoding']).toBe('identity')
    expect(echo.headers.forwarded).toBeUndefined()
  })

  test('trustForwarded appends to the incoming chain', async () => {
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl }, defaults: { trustForwarded: true, forwarded: true } })
    const echo = await json(await fetch(`${url}/api/x`, { headers: { 'x-forwarded-for': '1.2.3.4', forwarded: 'for=1.2.3.4' } }))
    expect(echo.headers['x-forwarded-for']).toMatch(/^1\.2\.3\.4, (::ffff:)?127\.0\.0\.1$/)
    expect(echo.headers.forwarded).toMatch(/^for=1\.2\.3\.4, for=/)
    // The proxy in front reported neither: both come from this connection.
    expect(echo.headers['x-forwarded-proto']).toBe('http')
    expect(echo.headers['x-forwarded-host']).toBe(new URL(url).host)
  })

  test('trustForwarded keeps the public protocol and host, also in Forwarded and Location', async () => {
    const { url } = await proxyApp({ routes: { '/api': `${upstreamUrl}/base` }, defaults: { trustForwarded: true, forwarded: true } })
    const headers = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'public.example' }
    const echo = await json(await fetch(`${url}/api/x`, { headers }))
    expect(echo.headers['x-forwarded-proto']).toBe('https')
    expect(echo.headers['x-forwarded-host']).toBe('public.example')
    expect(echo.headers.forwarded).toEndWith(';proto=https;host=public.example')
    expect(echo.headers.host).toBe(new URL(url).host)
    const redirect = await fetch(`${url}/api/redirect`, { headers, redirect: 'manual' })
    expect(redirect.headers.get('location')).toBe('https://public.example/api/login?x=1')
  })

  test('forwarding headers are ignored without trustForwarded, even when the app trusts its proxy', async () => {
    const app = new AsterFlow({ driver: adapters.node, logger: new QuietLogger(), trustProxy: true }).use(httpProxyPlugin, { routes: { '/api': upstreamUrl } })
    await app.listen({ port: 0, host: '127.0.0.1' })
    cleanup.push(() => app.close({ force: true }))
    const { port } = (app.driver.server as unknown as Server).address() as AddressInfo
    const echo = await json(await fetch(`http://127.0.0.1:${port}/api/x`, { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.example' } }))
    expect(echo.headers['x-forwarded-proto']).toBe('http')
    expect(echo.headers['x-forwarded-host']).toBe(`127.0.0.1:${port}`)
  })

  test('unmatched paths fall through to 404; stripPrefix false; changeOrigin; forwarded', async () => {
    const { url } = await proxyApp({
      routes: { '/api': upstreamUrl, '/keep': { target: upstreamUrl, stripPrefix: false, changeOrigin: true, forwarded: true, xForwarded: false, via: 'aster' } }
    })
    const missing = await fetch(`${url}/apix`)
    expect(missing.status).toBe(404)
    expect((await missing.json() as { code: string }).code).toBe('ROUTE_NOT_FOUND')
    const echo = await json(await fetch(`${url}/keep/a`))
    expect(echo.url).toBe('/keep/a')
    expect(echo.headers.host).toBe(`127.0.0.1:${upstreamPort}`)
    expect(echo.headers['x-forwarded-for']).toBeUndefined()
    expect(echo.headers.forwarded).toMatch(/^for=("\[.*\]"|127\.0\.0\.1);proto=http;host="127\.0\.0\.1:\d+"$/)
    expect(echo.headers.via).toBe('1.1 aster')
  })

  test('route extension forwards, wins over the prefix map, never runs the handler; defaults apply', async () => {
    let called = false
    const route = new Method({ path: '/svc', methods: ['post'] })
      .proxy({ target: `${upstreamUrl}/base`, rewrite: { '^/svc': '/renamed' } })
      .handler(({ response }) => { called = true; return response.success({}) })
    const plain = new Method({ path: '/plain' }).proxy(upstreamUrl).handler(({ response }) => response.success({}))
    const viaUrl = new Method({ path: '/viaurl' }).proxy(new URL(upstreamUrl)).handler(({ response }) => response.success({}))
    const special = new Method({ path: '/api/special' }).proxy(`${upstreamUrl}/base`).handler(({ response }) => response.success({}))
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl }, defaults: { rewriteRequestHeaders: (h) => { h.set('x-req', 'added') } } }, route, plain, viaUrl, special)
    const echo = await json(await fetch(`${url}/svc`, { method: 'POST', body: 'hello' }))
    expect(called).toBe(false)
    expect(echo).toMatchObject({ method: 'POST', url: '/base/renamed', body: 'hello' })
    expect(echo.headers['x-req']).toBe('added')
    expect((await json(await fetch(`${url}/plain?q=1`))).url).toBe('/plain?q=1')
    expect((await json(await fetch(`${url}/viaurl`))).url).toBe('/viaurl')
    expect((await json(await fetch(`${url}/api/special`))).url).toBe('/base/api/special')
    expect((await json(await fetch(`${url}/api/other`))).url).toBe('/other')
  })

  test('SSRF: double slash stays on the upstream; dynamic target outside allowlist or without one is 403', async () => {
    const { url } = await proxyApp({
      routes: {
        '/api': upstreamUrl,
        '/dyn': { target: (req) => `http://${req.getHeaders()['x-target'] ?? 'nowhere'}`, allowedHosts: [`127.0.0.1:${upstreamPort}`] },
        '/open': { target: () => upstreamUrl }
      }
    })
    const echo = await json(await fetch(`${url}/api//evil.example/x`))
    // Bun's `fetch` collapses `//`; what matters is that the host stays the upstream.
    expect(echo.url).toMatch(/^\/\/?evil\.example\/x$/)
    expect(echo.headers.host).toBe(new URL(url).host)
    const ok = await fetch(`${url}/dyn/a`, { headers: { 'x-target': `127.0.0.1:${upstreamPort}` } })
    expect((await json(ok)).url).toBe('/a')
    for (const path of ['/dyn/a', '/open/a']) {
      const forbidden = await fetch(`${url}${path}`, { headers: { 'x-target': 'evil.example' } })
      expect(forbidden.status).toBe(403)
      expect(await forbidden.json()).toMatchObject({ error: 'FORBIDDEN', code: 'PROXY_FORBIDDEN_TARGET' })
    }
  })

  test('hop-by-hop headers are removed in both directions', async () => {
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl } })
    const echo = await json(await fetch(`${url}/api/echo`, {
      headers: { connection: 'x-drop', 'x-drop': '1', te: 'trailers', 'proxy-authorization': 'Basic abc', 'x-ok': '1' }
    }))
    expect(echo.headers['x-drop']).toBeUndefined()
    expect(echo.headers.te).toBeUndefined()
    expect(echo.headers['proxy-authorization']).toBeUndefined()
    expect(echo.headers['x-ok']).toBe('1')
    const res = await fetch(`${url}/api/hop`)
    expect(res.headers.get('x-secret')).toBeNull()
    expect(res.headers.get('proxy-authenticate')).toBeNull()
    expect(res.headers.get('x-keep')).toBe('yes')
    expect(await res.text()).toBe('hop')
  })

  test('streams a large request body without buffering', async () => {
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl } })
    const data = new Uint8Array(5 * 1024 * 1024).map((_, i) => i % 251)
    let offset = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= data.length) return controller.close()
        controller.enqueue(data.subarray(offset, offset += 256 * 1024))
      }
    })
    const echo = await json(await fetch(`${url}/api/upload`, { method: 'PUT', body, duplex: 'half' } as RequestInit))
    expect(echo.sha).toBe(createHash('sha256').update(data).digest('hex'))
    expect(echo.headers['content-length']).toBeUndefined()
  })

  test('streams the response body chunk by chunk', async () => {
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl } })
    const res = await fetch(`${url}/api/chunked`)
    const reader = res.body!.getReader()
    // Without the signal the upstream never ends: reading `chunk1` proves the streaming.
    try {
      const first = await reader.read()
      expect(new TextDecoder().decode(first.value)).toBe('chunk1')
    } catch (error) {
      await reader.cancel()
      throw error
    } finally {
      // Always releases the upstream, even if the assertion fails.
      emit('chunked:continue')
    }
    let rest = ''
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += new TextDecoder().decode(chunk.value)
    expect(rest).toBe('chunk2')
  })

  test('HEAD, 204, 304, Set-Cookie attributes, gzip and unknown encodings', async () => {
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl } })
    const head = await fetch(`${url}/api/echo`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('application/json')
    expect(head.headers.get('x-upstream')).toBe('yes')
    expect(await head.text()).toBe('')
    const empty = await fetch(`${url}/api/204`)
    expect(empty.status).toBe(204)
    expect(empty.headers.get('x-empty')).toBe('yes')
    expect(await empty.text()).toBe('')
    const notModified = await fetch(`${url}/api/304`)
    expect(notModified.status).toBe(304)
    expect(notModified.headers.get('etag')).toBe('"v1"')
    expect(await notModified.text()).toBe('')
    const cookies = await fetch(`${url}/api/cookies`)
    // A line without `=` is forwarded unchanged (the user agent decides).
    expect(cookies.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; HttpOnly', 'flag'])
    expect(logLines.filter((line) => line.startsWith('warn:'))).toEqual([])
    const gzip = await fetch(`${url}/api/gzip`)
    expect(gzip.headers.get('content-encoding')).toBeNull()
    expect(gzip.headers.get('x-ae')).toBe('identity')
    expect(await gzip.text()).toBe('plain text')
    const custom = await fetch(`${url}/api/custom-encoding`, { decompress: false } as RequestInit)
    expect(custom.headers.get('content-encoding')).toBe('x-custom')
    expect(custom.headers.get('content-length')).toBe('3')
    expect(custom.headers.get('content-type')).toBe('application/octet-stream')
  })

  test('same-name Set-Cookie lines with different Path are all relayed in order', async () => {
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl } })
    const res = await fetch(`${url}/api/dup-cookies`)
    expect(res.headers.getSetCookie()).toEqual(DUP_COOKIES)
    expect(logLines.filter((line) => line.startsWith('warn:'))).toEqual([])
    await res.body?.cancel()
  })

  test('forwards the client Content-Length with a fixed-size streamed body', async () => {
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl } })
    const echo = await json(await fetch(`${url}/api/upload`, { method: 'POST', body: 'hello world', headers: { 'content-type': 'text/plain' } }))
    expect(echo.body).toBe('hello world')
    expect(echo.headers['content-length']).toBe('11')
    expect(echo.headers['transfer-encoding']).toBeUndefined()
  })

  test('getPath/getSearch: encoded ? stays in the path, query is kept, empty query is dropped', async () => {
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl } })
    expect((await json(await fetch(`${url}/api/a%3Fb?q=1&r`))).url).toBe('/a%3Fb?q=1&r')
    expect((await json(await fetch(`${url}/api/x?`))).url).toBe('/x')
  })

  test('a dot-segment path that normalizes into a prefix is still proxied', async () => {
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl } })
    // `fetch` would normalize `..`; a raw socket sends the path as is.
    const { connect } = await import('net')
    const { port } = new URL(url)
    const raw = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(port), '127.0.0.1', () => socket.write('GET /x/%2e%2e/api/echo HTTP/1.1\r\nHost: t\r\nConnection: close\r\n\r\n'))
      let data = ''
      socket.on('data', (chunk) => { data += String(chunk) })
      socket.on('end', () => resolve(data))
      socket.on('error', reject)
    })
    expect(raw).toStartWith('HTTP/1.1 200')
    expect(raw).toContain('"url":"/echo"')
  })

  test('a non-proxied request never normalizes the path', async () => {
    const other = new Method({ path: '/other' }).handler(({ response }) => response.success({ ok: true }))
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl } }, other)
    const original = ProxyRouter.normalizePath
    let calls = 0
    ProxyRouter.normalizePath = (path) => { calls++; return original(path) }
    try {
      expect((await fetch(`${url}/other?x=1`)).status).toBe(200)
      expect((await fetch(`${url}/missing`)).status).toBe(404)
    } finally {
      ProxyRouter.normalizePath = original
    }
    expect(calls).toBe(0)
  })

  test('redirect Location is rewritten to the client origin (absolute and absolute-path)', async () => {
    const { url } = await proxyApp({ routes: { '/api': `${upstreamUrl}/base`, '/raw': { target: `${upstreamUrl}/base`, rewriteLocation: false } } })
    const res = await fetch(`${url}/api/redirect`, { redirect: 'manual' })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`${url}/api/login?x=1`)
    expect(res.headers.get('content-location')).toBe('/relative')
    const relative = await fetch(`${url}/api/redirect-relative`, { redirect: 'manual' })
    expect(relative.headers.get('location')).toBe('/api/login')
    expect(relative.headers.get('content-location')).toBe('/api')
    const raw = await fetch(`${url}/raw/redirect`, { redirect: 'manual' })
    expect(raw.headers.get('location')).toBe(`${upstreamUrl}/base/login?x=1`)
  })

  test('header hooks rewrite and failing hooks become 502', async () => {
    const { url } = await proxyApp({
      routes: {
        '/api': { target: upstreamUrl, rewriteResponseHeaders: (h, ctx) => { h.delete('server'); h.set('x-status', String(ctx.status)); h.set('x-prefix', String(ctx.prefix)) } },
        '/new': { target: upstreamUrl, rewriteResponseHeaders: () => new Headers({ 'x-only': '1' }), rewriteRequestHeaders: () => new Headers({ 'x-fresh': '1' }) },
        '/bad-req': { target: upstreamUrl, rewriteRequestHeaders: () => { throw new Error('req hook') } },
        '/bad-res': { target: upstreamUrl, rewriteResponseHeaders: () => { throw new Error('res hook') } }
      }
    })
    const res = await fetch(`${url}/api/echo`)
    expect(res.headers.get('server')).toBeNull()
    expect(res.headers.get('x-status')).toBe('200')
    expect(res.headers.get('x-prefix')).toBe('/api')
    await res.body?.cancel()
    const fresh = await fetch(`${url}/new/echo`)
    expect(fresh.headers.get('x-only')).toBe('1')
    expect(fresh.headers.get('x-upstream')).toBeNull()
    expect((await json(fresh)).headers['x-fresh']).toBe('1')
    for (const path of ['/bad-req/x', '/bad-res/x']) {
      const bad = await fetch(`${url}${path}`)
      expect(bad.status).toBe(502)
      expect(await bad.json()).toMatchObject({ error: 'HTTP_502', code: 'PROXY_BAD_GATEWAY', message: 'Proxy failed' })
    }
  })

  test('connection refused is 502, slow headers is 504', async () => {
    const closed = createServer()
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve))
    const deadPort = (closed.address() as AddressInfo).port
    await new Promise((resolve) => closed.close(resolve))
    const { url } = await proxyApp({
      routes: { '/dead': `http://127.0.0.1:${deadPort}`, '/slow': { target: upstreamUrl, timeout: 100 } }
    })
    const dead = await fetch(`${url}/dead/x`)
    expect(dead.status).toBe(502)
    expect(await dead.json()).toMatchObject({ code: 'PROXY_BAD_GATEWAY', message: 'Upstream request failed' })
    const slow = await fetch(`${url}/slow/slow-headers`)
    expect(slow.status).toBe(504)
    expect(await slow.json()).toMatchObject({ error: 'HTTP_504', code: 'PROXY_GATEWAY_TIMEOUT' })
  })

  test('invalid config makes listen() reject (target, protocol, regex, .proxy() route)', async () => {
    const attempt = async (config: HttpProxyConfig, ...routes: unknown[]) => {
      const app = new AsterFlow({ driver: adapters.node, logger: new QuietLogger() }).use(httpProxyPlugin, config) as unknown as LooseApp
      for (const route of routes) app.controller(route)
      try {
        await app.listen({ port: 0, host: '127.0.0.1' })
      } finally {
        await app.close({ force: true }).catch(() => {})
      }
    }
    await expect(attempt({ routes: { '/broken': 'http://' } })).rejects.toThrow('Invalid proxy target')
    await expect(attempt({ routes: { '/ftp': 'ftp://x.test' } })).rejects.toThrow('it must be an absolute http:// or https:// URL')
    const configError = await attempt({ routes: { '/broken': 'http://' } }).catch((error: unknown) => error)
    expect(configError).not.toBeInstanceOf(ProxyError)
    expect((configError as Error).cause).toBeInstanceOf(ProxyError)
    await expect(attempt({ routes: { '/re': { target: upstreamUrl, rewrite: { '[': '/' } } } })).rejects.toThrow()
    const bad = new Method({ path: '/bad' }).proxy('not a url').handler(({ response }) => response.success({}))
    await expect(attempt({}, bad)).rejects.toThrow('Invalid proxy target')
  })

  test('proxyTimeout alone answers 504 before the headers arrive', async () => {
    const { url } = await proxyApp({ routes: { '/api': { target: upstreamUrl, timeout: 0, proxyTimeout: 100 } } })
    const res = await fetch(`${url}/api/slow-headers`)
    expect(res.status).toBe(504)
    expect(await res.json()).toMatchObject({ code: 'PROXY_GATEWAY_TIMEOUT' })
  })

  test('proxyTimeout aborts a body mid-stream; timeout 0 disables the header timer', async () => {
    const { url } = await proxyApp({ routes: { '/api': { target: upstreamUrl, timeout: 0, proxyTimeout: 200 } } })
    const res = await fetch(`${url}/api/endless`)
    expect(res.status).toBe(200)
    await expect(res.text()).rejects.toThrow()
    await waitFor('endless:close')
  })

  test('a quick request clears its timers', async () => {
    const { url } = await proxyApp({ routes: { '/api': { target: upstreamUrl, timeout: 61_234, proxyTimeout: 62_345 } } })
    const created = new Set<unknown>()
    const cleared = new Set<unknown>()
    const realSet = globalThis.setTimeout
    const realClear = globalThis.clearTimeout
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      const handle = realSet(fn, ms)
      if (ms === 61_234 || ms === 62_345) created.add(handle)
      return handle
    }) as typeof setTimeout
    globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
      cleared.add(handle)
      realClear(handle)
    }) as typeof clearTimeout
    try {
      expect((await json(await fetch(`${url}/api/fast`))).url).toBe('/fast')
    } finally {
      globalThis.setTimeout = realSet
      globalThis.clearTimeout = realClear
    }
    expect(created.size).toBe(2)
    for (const handle of created) expect(cleared.has(handle)).toBe(true)
    expect(logLines.filter((line) => line.startsWith('error:'))).toEqual([])
  })

  test('client disconnect aborts the upstream request and response', async () => {
    const { url } = await proxyApp({ routes: { '/api': upstreamUrl } })
    const controller = new AbortController()
    const pending = fetch(`${url}/api/slow-headers`, { signal: controller.signal }).catch(() => 'aborted')
    await waitFor('slow-headers:arrived')
    controller.abort()
    expect(await pending).toBe('aborted')
    await waitFor('slow-headers:close')

    const download = new AbortController()
    const res = await fetch(`${url}/api/endless`, { signal: download.signal })
    await res.body!.getReader().read()
    download.abort()
    await waitFor('endless:close')
    expect(logLines.filter((line) => line.startsWith('error:Proxy request failed'))).toEqual([])
  })
})

interface AdapterTarget {
  name: string
  driver: Adapter<Runtime.Fastify> | Adapter<Runtime.Bun> | Adapter<Runtime.Express>
  listen(app: LooseApp): Promise<string>
}

const adapterTargets: AdapterTarget[] = [
  {
    name: 'express',
    driver: adapters.express,
    async listen(app) {
      await app.listen(express(), 0, '127.0.0.1')
      return `http://127.0.0.1:${((app.driver.server as unknown as Server).address() as AddressInfo).port}`
    }
  },
  {
    name: 'fastify',
    driver: adapters.fastify,
    async listen(app) {
      await app.listen(fastify(), { port: 0, host: '127.0.0.1' }, () => {})
      return `http://127.0.0.1:${((app.driver.server as unknown as Server).address() as AddressInfo).port}`
    }
  },
  {
    name: 'bun',
    driver: adapters.bun,
    async listen(app) {
      await app.listen({ port: 0, hostname: '127.0.0.1' })
      return (app.driver.server as unknown as { url: URL }).url.origin
    }
  }
]

describe.each(adapterTargets)('plugin over $name', (target) => {
  async function start(): Promise<string> {
    const app = new AsterFlow({ driver: target.driver as unknown as Adapter<Runtime.Node>, logger: new QuietLogger() })
      .use(httpProxyPlugin, { routes: { '/api': upstreamUrl } }) as unknown as LooseApp
    const url = await target.listen(app)
    cleanup.push(() => app.close({ force: true }))
    return url
  }

  test('streams a POST body to the upstream (sha) and back', async () => {
    const url = await start()
    // Fastify rejects types without a parser (415): plain text is accepted by all.
    const data = new TextEncoder().encode('abcdefghij'.repeat(100_000))
    const echo = await json(await fetch(`${url}/api/upload?x=1`, { method: 'POST', body: data, headers: { 'content-type': 'text/plain' } }))
    expect(echo).toMatchObject({ method: 'POST', url: '/upload?x=1' })
    expect(echo.sha).toBe(createHash('sha256').update(data).digest('hex'))
  })

  test('relays every Set-Cookie line, including same-name cookies', async () => {
    const url = await start()
    const res = await fetch(`${url}/api/dup-cookies`)
    expect(res.headers.getSetCookie()).toEqual(DUP_COOKIES)
    await res.body?.cancel()
  })

  test('client disconnect closes the upstream response', async () => {
    const url = await start()
    const download = new AbortController()
    const res = await fetch(`${url}/api/endless`, { signal: download.signal })
    await res.body!.getReader().read()
    download.abort()
    await waitFor('endless:close')
  })
})

describe('plugin through dispatch (fetch Request raw)', () => {
  async function dispatchApp() {
    const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }), logger: new QuietLogger() }).use(httpProxyPlugin, { routes: { '/api': upstreamUrl } })
    await Reflect.apply(app.listen, app, [{}])
    const make = (path: string, signal?: AbortSignal) => new (app.classes.get(Request))(new globalThis.Request(`http://client.test${path}`, { signal }) as never, {
      getBody: () => ({ a: 1 }),
      ...(signal ? { getSignal: () => signal } : {}),
      getHeaders: () => ({ host: 'client.test', 'content-length': '7' }),
      getMethod: () => 'POST',
      getPathname: () => path
    })
    const send = async (path: string, signal?: AbortSignal) => await app.driver.dispatch(make(path, signal) as never, (r) => r) as AsterResponse
    return { send }
  }

  test('getBody fallback is re-serialized as JSON', async () => {
    const { send } = await dispatchApp()
    const response = await send('/api/x')
    const echo = JSON.parse(await new Response(response.getOutgoing().body as ReadableStream).text()) as Echo
    expect(echo).toMatchObject({ method: 'POST', url: '/x', body: '{"a":1}' })
    expect(echo.headers['content-type']).toBe('application/json')
    expect(echo.headers['x-forwarded-for']).toBeUndefined()
  })

  test('a pre-aborted client never reaches the upstream and logs at debug', async () => {
    const { send } = await dispatchApp()
    const before = upstreamRequests
    const aborted = await send('/api/x', AbortSignal.abort())
    expect(aborted.getOutgoing().status).toBe(499)
    expect(upstreamRequests).toBe(before)
    expect(seenEvents.size).toBe(0)
    expect(logLines.some((line) => line.startsWith('debug:Proxy request aborted by the client'))).toBe(true)
    expect(logLines.some((line) => line.startsWith('error:') || line.startsWith('warn:'))).toBe(false)
  })

  test('dot segments cannot escape the prefix', async () => {
    const { send } = await dispatchApp()
    const before = upstreamRequests
    for (const path of ['/api/../internal', '/api/%2e%2e/internal', '/api/%2E%2E/internal']) {
      const response = await send(path)
      expect(response.getOutgoing().status).toBe(404)
    }
    expect(upstreamRequests).toBe(before)
    const inside = await send('/api/a/../b')
    const echo = JSON.parse(await new Response(inside.getOutgoing().body as ReadableStream).text()) as Echo
    expect(echo.url).toBe('/b')
  })
})
