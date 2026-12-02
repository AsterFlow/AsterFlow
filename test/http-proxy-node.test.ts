import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { Agent as HttpAgent, createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { Agent as HttpsAgent } from 'https'
import type { AddressInfo } from 'net'
import { brotliCompressSync, gzipSync } from 'zlib'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { HttpProxy } from '../plugins/http-proxy/src/controllers/HttpProxy'
import { httpProxyPlugin, type HttpProxyConfig, type ProxyLogger, type ProxyRequest, type ProxyTarget } from '../plugins/http-proxy/src/index'
import { NodeTransport } from '../plugins/http-proxy/src/controllers/NodeTransport'

/** Upstream echo body. */
interface Echo {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  body: string
}

class QuietLogger extends Logger {
  protected override write(): void {}
}

const silent: ProxyLogger = { debug: () => {}, warn: () => {}, error: () => {} }
let closed = 0

async function upstreamHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = (req.url ?? '/').replace(/^\/base/, '')
  req.on('close', () => { closed++ })
  if (url === '/gzip') {
    const zipped = gzipSync('zipped')
    res.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'text/plain', 'content-length': String(zipped.length) })
    return void res.end(zipped)
  }
  if (url === '/chain') {
    res.writeHead(200, { 'content-encoding': 'gzip, identity, br', 'content-type': 'text/plain' })
    return void res.end(brotliCompressSync(gzipSync('chained')))
  }
  if (url === '/unknown') {
    res.writeHead(200, { 'content-encoding': 'gzip, foo', 'content-length': '3' })
    return void res.end('raw')
  }
  if (url === '/broken-gzip') {
    res.writeHead(200, { 'content-encoding': 'gzip' })
    return void res.end('not gzip')
  }
  if (url === '/304') {
    res.writeHead(304, { etag: '"v1"', 'content-encoding': 'gzip' })
    return void res.end()
  }
  if (url === '/redirect') {
    res.writeHead(302, { location: `http://127.0.0.1:${upstreamPort}/base/login?x=1`, 'set-cookie': ['a=1; Path=/a', 'b=2; Path=/b'], connection: 'x-secret', 'x-secret': '1' })
    return void res.end()
  }
  if (url === '/slow-headers') {
    const timer = setTimeout(() => res.end('late'), 2000)
    req.on('close', () => clearTimeout(timer))
    return
  }
  if (url === '/idle') {
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'x-idle': 'yes' })
    return void res.flushHeaders()
  }
  if (url === '/slow-body') {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.write('first')
    const timer = setTimeout(() => res.end('late'), 2000)
    req.on('close', () => clearTimeout(timer))
    return
  }
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const echo: Echo = { method: req.method ?? '', url, headers: req.headers, body: Buffer.concat(chunks).toString() }
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(JSON.stringify(echo))) })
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
})

interface LooseApp {
  listen(...args: unknown[]): Promise<void>
  close(options?: { force?: boolean }): Promise<void>
  driver: { server: unknown }
}

/** Real Node-adapter app with the plugin forced onto the `node:http` transport. */
async function nodeApp(target: Partial<ProxyTarget> = {}): Promise<string> {
  const config: HttpProxyConfig = { routes: { '/api': { target: upstreamUrl, transport: 'node', ...target } } }
  const app = new AsterFlow({ driver: adapters.node, logger: new QuietLogger() }).use(httpProxyPlugin, config) as unknown as LooseApp
  await app.listen({ port: 0, host: '127.0.0.1' })
  cleanup.push(() => app.close({ force: true }))
  return `http://127.0.0.1:${((app.driver.server as Server).address() as AddressInfo).port}`
}

/** Fake request (raw = Fetch `Request`) for direct `forward()` calls. */
function fakeRequest(path: string, init: { method?: string, headers?: Record<string, string>, body?: unknown, stream?: ReadableStream<Uint8Array> | null, signal?: AbortSignal } = {}): ProxyRequest {
  const raw = new globalThis.Request(`http://client.test${path}`, { signal: init.signal })
  return new Request(raw as never, {
    getBody: () => init.body,
    getBodyStream: () => init.stream ?? null,
    getIp: () => '10.0.0.1',
    ...(init.signal ? { getSignal: () => init.signal! } : {}),
    getHeaders: () => init.headers ?? {},
    getMethod: () => init.method ?? 'GET',
    getPathname: () => path
  }) as unknown as ProxyRequest
}

/** Forwards through a `node`-transport proxy and parses the streamed echo. */
async function forwardEcho(init: Parameters<typeof fakeRequest>[1], options: Partial<ProxyTarget> = {}): Promise<Echo> {
  // A body that another plugin already read still has the framing the client sent.
  const framed = init?.body === undefined ? init : { ...init, headers: { 'content-length': '1', ...init.headers } }
  const proxy = new HttpProxy({ target: upstreamUrl, transport: 'node', ...options }, silent)
  const response = await proxy.forward(fakeRequest('/echo', framed), new AsterResponse(), { rest: '/echo' })
  const body = response.getOutgoing().body as AsyncIterable<Uint8Array>
  const chunks: Buffer[] = []
  for await (const chunk of body) chunks.push(Buffer.from(chunk))
  return JSON.parse(Buffer.concat(chunks).toString()) as Echo
}

describe('transport selection', () => {
  test('auto picks node:http only on Node; explicit values win', () => {
    expect(NodeTransport.isNode).toBe(false)
    const send = (proxy: HttpProxy) => (proxy as unknown as { send: unknown }).send
    expect(send(new HttpProxy({ target: upstreamUrl }))).toBe(HttpProxy.viaFetch)
    expect(send(new HttpProxy({ target: upstreamUrl, transport: 'node' }))).toBe(NodeTransport.send)
    const descriptor = Object.getOwnPropertyDescriptor(NodeTransport, 'isNode')!
    Object.defineProperty(NodeTransport, 'isNode', { get: () => true, configurable: true })
    try {
      expect(send(new HttpProxy({ target: upstreamUrl }))).toBe(NodeTransport.send)
      expect(send(new HttpProxy({ target: upstreamUrl, transport: 'fetch' }))).toBe(HttpProxy.viaFetch)
    } finally {
      Object.defineProperty(NodeTransport, 'isNode', descriptor)
    }
  })

  test('keep-alive agents are shared per protocol', () => {
    const http = NodeTransport.agent('http:')
    const https = NodeTransport.agent('https:')
    expect(http).toBeInstanceOf(HttpAgent)
    expect(https).toBeInstanceOf(HttpsAgent)
    expect(NodeTransport.agent('http:')).toBe(http)
    expect(NodeTransport.agent('https:')).toBe(https)
    expect((http as HttpAgent & { keepAlive: boolean }).keepAlive).toBe(true)
  })

  test('decoders: identity/empty skipped, unknown passes through, order reversed', () => {
    expect(NodeTransport.decoders(null)).toBeUndefined()
    expect(NodeTransport.decoders(' identity , ')).toBeUndefined()
    expect(NodeTransport.decoders('gzip, weird')).toBeUndefined()
    expect(NodeTransport.decoders('X-GZIP, deflate')).toHaveLength(2)
  })
})

describe('node transport over a real app', () => {
  test('GET forwards headers once, strips hop-by-hop and forwarding, keeps query', async () => {
    const url = await nodeApp({ via: 'aster' })
    const res = await fetch(`${url}/api/echo?q=1`, { headers: { connection: 'x-drop', 'x-drop': '1', 'x-forwarded-for': '6.6.6.6', 'x-keep': 'k', 'accept-encoding': 'gzip' } })
    expect(res.status).toBe(200)
    const echo = (await res.json()) as Echo
    expect(echo.url).toBe('/echo?q=1')
    expect(echo.headers['x-keep']).toBe('k')
    expect(echo.headers['x-drop']).toBeUndefined()
    expect(echo.headers['x-forwarded-for']).toMatch(/^(::ffff:)?127\.0\.0\.1$/)
    expect(echo.headers['accept-encoding']).toBe('identity')
    expect(echo.headers.via).toBe('1.1 aster')
    expect(echo.headers['content-length']).toBeUndefined()
  })

  test('POST streams the client body with its Content-Length', async () => {
    const url = await nodeApp()
    const echo = (await (await fetch(`${url}/api/echo`, { method: 'POST', body: 'hello world' })).json()) as Echo
    expect(echo).toMatchObject({ method: 'POST', body: 'hello world' })
    expect(echo.headers['content-length']).toBe('11')
  })

  test('redirects are not followed; Location rewritten; Set-Cookie lines kept; Connection-listed dropped', async () => {
    const url = await nodeApp({ target: `${upstreamUrl}/base` })
    const res = await fetch(`${url}/api/redirect`, { redirect: 'manual' })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`${url}/api/login?x=1`)
    expect(res.headers.getSetCookie()).toEqual(['a=1; Path=/a', 'b=2; Path=/b'])
    expect(res.headers.get('x-secret')).toBeNull()
  })

  test('gzip and chained gzip+br are decoded; encoding and stale length dropped', async () => {
    const url = await nodeApp()
    const zipped = await fetch(`${url}/api/gzip`)
    expect(zipped.headers.get('content-encoding')).toBeNull()
    expect(await zipped.text()).toBe('zipped')
    const chained = await fetch(`${url}/api/chain`)
    expect(chained.headers.get('content-encoding')).toBeNull()
    expect(await chained.text()).toBe('chained')
  })

  test('an unknown coding passes the body through untouched with its length', async () => {
    const url = await nodeApp()
    const res = await fetch(`${url}/api/unknown`, { decompress: false } as RequestInit)
    expect(res.headers.get('content-encoding')).toBe('gzip, foo')
    expect(res.headers.get('content-length')).toBe('3')
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('raw')
  })

  test('HEAD and 304 skip the body (no decoder on an empty gzip body)', async () => {
    const url = await nodeApp()
    const head = await fetch(`${url}/api/echo`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    const notModified = await fetch(`${url}/api/304`)
    expect(notModified.status).toBe(304)
    expect(notModified.headers.get('etag')).toBe('"v1"')
  })

  test('a corrupt gzip body cuts the connection without leaking the raw bytes', async () => {
    const url = await nodeApp()
    const res = await fetch(`${url}/api/broken-gzip`)
    await expect(res.text()).rejects.toMatchObject({ code: 'ECONNRESET' })
  })

  test('the headers of an idle upstream stream reach the client before its first chunk', async () => {
    const url = await nodeApp()
    const controller = new AbortController()
    // The upstream never sends a body: without its headers this waits until the timeout of the test.
    const res = await fetch(`${url}/api/idle`, { signal: controller.signal })
    expect(res.headers.get('x-idle')).toBe('yes')
    controller.abort()
  })

  test('timeout answers 504; proxyTimeout cuts a body mid-stream', async () => {
    const url = await nodeApp({ timeout: 100 })
    expect((await fetch(`${url}/api/slow-headers`)).status).toBe(504)
    const slow = await nodeApp({ timeout: 0, proxyTimeout: 150 })
    const res = await fetch(`${slow}/api/slow-body`)
    expect(res.status).toBe(200)
    expect(await res.text().then(() => 'ok', () => 'error')).toBe('error')
  })

  test('the client leaving mid-body closes the upstream request', async () => {
    const url = await nodeApp({ timeout: 0 })
    const before = closed
    const controller = new AbortController()
    const res = await fetch(`${url}/api/slow-body`, { signal: controller.signal })
    const reader = res.body!.getReader()
    await reader.read()
    controller.abort()
    for (let i = 0; i < 100 && closed === before; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    expect(closed).toBeGreaterThan(before)
  })
})

describe('node transport units', () => {
  test('buffered bodies get an exact Content-Length; FormData/URLSearchParams/Blob are encoded', async () => {
    expect((await forwardEcho({ method: 'POST', body: 'héllo' })).headers['content-length']).toBe('6')
    const bytes = await forwardEcho({ method: 'PUT', body: new TextEncoder().encode('abc').buffer })
    expect(bytes).toMatchObject({ body: 'abc' })
    const view = await forwardEcho({ method: 'POST', body: new Uint8Array([0, 120, 121, 0]).subarray(1, 3) })
    expect(view.body).toBe('xy')
    const form = new FormData()
    form.set('f', 'v')
    const multipart = await forwardEcho({ method: 'POST', body: form, headers: { 'content-type': 'text/plain' } })
    expect(multipart.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/)
    expect(multipart.body).toContain('name="f"')
    const search = await forwardEcho({ method: 'POST', body: new URLSearchParams({ a: '1' }) })
    expect(search).toMatchObject({ body: 'a=1' })
    expect(search.headers['content-type']).toMatch(/^application\/x-www-form-urlencoded/)
    const blob = await forwardEcho({ method: 'POST', body: new Blob(['b']) })
    expect(blob.body).toBe('b')
    expect(blob.headers['content-type']).toBeUndefined()
    const json = await forwardEcho({ method: 'POST', body: { a: 1 } })
    expect(json).toMatchObject({ body: '{"a":1}' })
  })

  test('a bodiless POST sends Content-Length: 0; GET sends none; streams are piped', async () => {
    expect((await forwardEcho({ method: 'POST' })).headers['content-length']).toBe('0')
    expect((await forwardEcho({})).headers['content-length']).toBeUndefined()
    const stream = new ReadableStream<Uint8Array>({ start: (c) => { c.enqueue(new TextEncoder().encode('streamed')); c.close() } })
    const echo = await forwardEcho({ method: 'POST', stream, headers: { 'content-length': '8' } })
    expect(echo).toMatchObject({ body: 'streamed' })
    expect(echo.headers['content-length']).toBe('8')
  })

  test('a failing request stream rejects as 502', async () => {
    const proxy = new HttpProxy({ target: upstreamUrl, transport: 'node' }, silent)
    const stream = new ReadableStream<Uint8Array>({ pull: (c) => c.error(new Error('boom')) })
    const response = await proxy.forward(fakeRequest('/echo', { method: 'POST', stream, headers: { 'transfer-encoding': 'chunked' } }), new AsterResponse(), { rest: '/echo' })
    expect(response.getOutgoing().status).toBe(502)
  })

  test('connection refused is a 502 with the system reason', async () => {
    const proxy = new HttpProxy({ target: 'http://127.0.0.1:9', transport: 'node' }, silent)
    const response = await proxy.forward(fakeRequest('/x'), new AsterResponse(), { rest: '/x' })
    expect(response.getOutgoing().status).toBe(502)
    expect(JSON.stringify(response.getOutgoing().body)).toContain('ECONNREFUSED')
  })

  test('client abort while waiting for headers answers 499', async () => {
    const proxy = new HttpProxy({ target: upstreamUrl, transport: 'node' }, silent)
    const controller = new AbortController()
    const pending = proxy.forward(fakeRequest('/slow-headers', { signal: controller.signal }), new AsterResponse(), { rest: '/slow-headers' })
    setTimeout(() => controller.abort(), 50)
    expect((await pending).getOutgoing().status).toBe(499)
  })

  test('a throwing response hook releases the upstream body (both transports)', async () => {
    for (const transport of ['node', 'fetch'] as const) {
      const proxy = new HttpProxy({ target: upstreamUrl, transport, rewriteResponseHeaders: () => { throw new Error('hook') } }, silent)
      const response = await proxy.forward(fakeRequest('/echo'), new AsterResponse(), { rest: '/echo' })
      expect(response.getOutgoing().status).toBe(502)
    }
  })
})
