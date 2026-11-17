import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify, { type FastifyInstance } from 'fastify'
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server as HttpServer } from 'http'
import { connect, type AddressInfo } from 'net'
import { AsterFlow, Logger, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { ClassRegistry, Mixin, Plugin, PluginConfigError } from '../packages/plugin/src/index'
import { AsterRequest, BodyTooLargeError, createBunRequest, createExpressRequest, createFastifyRequest, createNodeRequest, Request } from '../packages/request/src/index'
import { ParsedBody } from '../packages/request/src/utils/ParsedBody'
import { AsterResponse, HeaderLine } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'

class MemoryLogger extends Logger {
  readonly lines: string[]
  constructor(scope?: string, lines: string[] = []) {
    super(scope)
    this.lines = lines
  }
  protected override createChild(scope: string): this {
    return new MemoryLogger(scope, this.lines) as this
  }
  protected override write(level: LogLevel, message: string, details?: unknown): void {
    this.lines.push(`${level}:${message}:${JSON.stringify(details ?? {})}`)
  }
}

type Runtime = 'node' | 'express' | 'fastify' | 'bun'
type App = { listen: (...args: never[]) => Promise<void>, close(options?: { force?: boolean }): Promise<void>, driver: AnyAdapter }

const apps: App[] = []
const servers: HttpServer[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close({ force: true })
  for (const server of servers.splice(0)) server.close()
})

const RUNTIMES: Runtime[] = ['node', 'express', 'fastify', 'bun']

/** Fastify sem parser de corpo: o payload chega cru ao AsterFlow. */
function bareFastify(): FastifyInstance {
  const server = fastify()
  server.removeAllContentTypeParsers()
  server.addContentTypeParser('*', (_req, _payload, done) => done(null))
  return server
}

async function listen(app: unknown, runtime: Runtime, server?: unknown): Promise<string> {
  const target = app as App
  apps.push(target)
  if (runtime === 'node') await Reflect.apply(target.listen, target, [{ port: 0, host: '127.0.0.1' }])
  if (runtime === 'express') await Reflect.apply(target.listen, target, [server ?? express(), 0, '127.0.0.1'])
  if (runtime === 'fastify') await Reflect.apply(target.listen, target, [server ?? bareFastify(), { port: 0, host: '127.0.0.1' }, () => {}])
  if (runtime === 'bun') {
    await Reflect.apply(target.listen, target, [{ port: 0, hostname: '127.0.0.1' }])
    return (target.driver.server as unknown as Bun.Server<unknown>).url.origin
  }
  return `http://127.0.0.1:${((target.driver.server as HttpServer).address() as AddressInfo).port}`
}

/** Pedido HTTP: `chunks` sem Content-Length vira chunked. */
function send(url: string, options: { method?: string, headers?: Record<string, string>, chunks?: string[] } = {}) {
  return new Promise<{ status: number, headers: IncomingHttpHeaders, body: string }>((resolve, reject) => {
    const req = httpRequest(url, { method: options.method ?? 'GET', headers: options.headers }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    req.on('error', reject)
    for (const chunk of options.chunks ?? []) req.write(chunk)
    req.end()
  })
}

/** Envia `head` cru por TCP e devolve o corpo da resposta (até o fim da conexão). */
function rawHttp(url: string, head: string): Promise<string> {
  const { hostname, port } = new URL(url)
  return new Promise((resolve, reject) => {
    let data = ''
    const socket = connect(Number(port), hostname, () => socket.write(head))
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => { data += chunk })
    // Corpo pode vir chunked: pega o JSON.
    socket.on('end', () => resolve(/\{.*\}/s.exec(data)?.[0] ?? data))
    socket.on('error', reject)
  })
}

const makeApp = (driver: AnyAdapter, maxBodyBytes?: number) => new AsterFlow({ driver, logger: new MemoryLogger(), maxBodyBytes })

describe('per-call body limit does not poison the shared read', () => {
  test.each(RUNTIMES)('%s: chunked getBody({ maxBytes }) rejects only that call', async (runtime) => {
    const app = makeApp(adapters[runtime] as AnyAdapter, 1000).controller(new Method({ path: '/b', methods: ['post'] }).handler(async ({ request, response }) => {
      // Concorrentes: o plain `getBody()` não herda o limite menor.
      const [tight, plain] = await Promise.allSettled([request.getBody({ maxBytes: 4 }), request.getBody()])
      const after = await request.getBody()
      return response.success({
        tight: tight.status === 'rejected' && BodyTooLargeError.is(tight.reason) ? tight.reason.limit : 'resolved',
        plain: plain.status === 'fulfilled' ? plain.value : 'rejected',
        after,
        wide: await request.getBody({ maxBytes: 999 })
      })
    }))
    const url = await listen(app, runtime)
    const res = await send(`${url}/b`, { method: 'POST', headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' }, chunks: ['{"a":', '12345}'] })
    expect(res.status).toBe(200)
    expect(JSON.parse(res.body)).toEqual({ tight: 4, plain: { a: 12345 }, after: { a: 12345 }, wide: { a: 12345 } })
  })

  test('the global limit still fails for everyone', async () => {
    const app = makeApp(adapters.node as AnyAdapter, 4).controller(new Method({ path: '/b', methods: ['post'] }).handler(async ({ request, response }) => response.success(await request.getBody({ maxBytes: 2 }) as never)))
    const url = await listen(app, 'node')
    const res = await send(`${url}/b`, { method: 'POST', headers: { 'transfer-encoding': 'chunked' }, chunks: ['123456'] })
    expect(res.status).toBe(413)
  })

  test('getBodySize per base', async () => {
    expect(ParsedBody.sizeOf('é')).toBe(2)
    expect(ParsedBody.sizeOf(new Uint8Array(3))).toBe(3)
    expect(ParsedBody.sizeOf({ a: 1 })).toBeUndefined()
    // Express com corpo já parseado como string, sem limite: o tamanho vem dele.
    const express1 = createExpressRequest({ headers: {}, body: 'hello', url: '/', method: 'POST' } as never)
    expect(await express1.getBody()).toBe('hello')
    await expect(express1.getBody({ maxBytes: 3 }) as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
    // Fastify estrutural (sem raw).
    const structural = createFastifyRequest({ headers: {}, body: 'hello', url: '/', method: 'POST' } as never)
    await expect(structural.getBody({ maxBytes: 3 }) as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
    expect(await structural.getBody()).toBe('hello')
    // Bun sem limite global: tamanho do texto.
    const bun = createBunRequest(new globalThis.Request('http://x/', { method: 'POST', body: 'abcdef' }))
    expect(await bun.getBody()).toBe('abcdef')
    await expect(bun.getBody({ maxBytes: 3 }) as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
    // Bun com limite global: o mesmo corpo serve chamadas seguintes.
    const limited = createBunRequest(new globalThis.Request('http://x/', { method: 'POST', body: 'abcdef' }))
    limited.maxBodyBytes = 100
    await expect(limited.getBody({ maxBytes: 3 }) as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
    expect(await limited.getBody()).toBe('abcdef')
    expect(await new Response(limited.getBodyStream()).text()).toBe('abcdef')
  })

  test('Express parsed body with a limit records the parsed size', async () => {
    const request = createExpressRequest({ headers: {}, body: Buffer.from('xyz'), url: '/', method: 'POST' } as never)
    request.maxBodyBytes = 10
    expect(await request.getBody({ maxBytes: 5 })).toEqual(Buffer.from('xyz'))
    await expect(request.getBody({ maxBytes: 2 }) as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
  })
})

describe('real Fastify with a parsed JSON body over the limit', () => {
  test('answers 413', async () => {
    const app = makeApp(adapters.fastify as AnyAdapter, 5).controller(new Method({ path: '/j', methods: ['post'] }).handler(async ({ request, response }) => response.success(await request.getBody() as never)))
    const url = await listen(app, 'fastify', fastify())
    const res = await send(`${url}/j`, { method: 'POST', headers: { 'content-type': 'application/json' }, chunks: ['{"a":123456}'] })
    expect(res.status).toBe(413)
  })
})

describe('header lines', () => {
  test('validated at the call site', () => {
    const response = new AsterResponse()
    expect(() => response.addHeaderLine('X-A', 'a\r\nb')).toThrow(TypeError)
    expect(() => response.addHeaderLine('Bad Name' as never, 'a')).toThrow(TypeError)
    const line = response.addHeaderLine('X-A', 'a\tb')
    expect(() => line.replace('x\ny')).toThrow(TypeError)
    expect(() => HeaderLine.validate('X', 1 as never)).toThrow(TypeError)
    expect(line.value).toBe('a\tb')
  })

  test('no-ops once headers were sent', () => {
    const response = new AsterResponse()
    const line = response.addHeaderLine('X-A', '1')
    expect(response.committed).toBe(false)
    response.toResponse()
    expect(response.committed).toBe(true)
    expect(line.replace('2')).toBe(false)
    expect(line.remove()).toBe(false)
    expect(() => response.addHeaderLine('X-B', '1')).toThrow(TypeError)
  })

  test('toServerResponse also commits', () => {
    const response = new AsterResponse()
    const line = response.addHeaderLine('X-A', '1')
    response.toServerResponse({ writeHead() {}, end() {}, getHeader: () => undefined } as never)
    expect(line.remove()).toBe(false)
  })

  test('setCookie with options replaces the plain form of the same name', () => {
    const response = new AsterResponse().setCookie('a', 'x').setCookie('b', 'y')
    response.setCookie('a', 'z', { path: '/' })
    expect(response.context.cookies as Record<string, string>).toEqual({ b: 'y' })
    expect(response.getOutgoing().headers.getSetCookie()).toEqual(['b=y', 'a=z; Path=/'])
  })

  test.each(RUNTIMES)('%s: Set-Cookie lines reach the client separately', async (runtime) => {
    const app = makeApp(adapters[runtime] as AnyAdapter).controller(new Method({ path: '/c', methods: ['get'] }).handler(({ response }) => {
      response.setCookie('sid', 'a', { path: '/' })
      response.setCookie('sid', 'b', { path: '/admin', domain: 'example.com' })
      response.setCookie('sid', 'c', { path: '/' })
      const gone = response.addHeaderLine('Set-Cookie', 'gone=1')
      const kept = response.addHeaderLine('Set-Cookie', 'kept=1')
      response.removeHeaderLine(gone)
      response.replaceHeaderLine(kept, 'kept=2')
      return response.success('ok')
    }))
    const url = await listen(app, runtime)
    const res = await fetch(`${url}/c`)
    expect(res.headers.getSetCookie()).toEqual(['sid=c; Path=/', 'sid=b; Domain=example.com; Path=/admin', 'kept=2'])
  })
})

describe('duplicate Cookie header lines on the wire', () => {
  const head = 'GET /h HTTP/1.1\r\nHost: x\r\nCookie: a=1\r\nCookie: b=2\r\nConnection: close\r\n\r\n'
  const route = () => new Method({ path: '/h', methods: ['get'] }).handler(({ request, response }) => response.success({ all: request.getHeaderAll('cookie') }))

  test('node keeps one value per line', async () => {
    const app = makeApp(adapters.node as AnyAdapter).controller(route())
    const body = await rawHttp(await listen(app, 'node'), head)
    expect(JSON.parse(body)).toEqual({ all: ['a=1', 'b=2'] })
  })

  test('bun: merged by the runtime, split back to the cookie pairs', async () => {
    const app = makeApp(adapters.bun as AnyAdapter).controller(route())
    const body = await rawHttp(await listen(app, 'bun'), head)
    const all = (JSON.parse(body) as { all: string[] }).all
    // Bun 1.4 junta com '; ' (um valor); a Fetch padrão com ', ' (re-separado).
    expect(all.flatMap((value) => value.split('; '))).toEqual(['a=1', 'b=2'])
  })
})

describe('header caches', () => {
  test('getRawHeaders is cached; getHeaders is cached unless cacheHeaders is off', () => {
    let reads = 0
    const base = { getBody: () => undefined, getHeaders: () => { reads++; return { cookie: 'a=1, b=2' } }, getMethod: () => 'GET', getPathname: () => '/' }
    const request = new Request({} as never, base)
    expect(request.getRawHeaders()).toBe(request.getRawHeaders())
    expect(request.getHeaderAll('cookie')).toEqual(['a=1', 'b=2'])
    expect(reads).toBe(1)
    request.getHeaders()
    request.getHeaders()
    expect(reads).toBe(1)
    class Uncached extends AsterRequest {
      static override cacheHeaders = false
    }
    const uncached = new Uncached({} as never, base)
    uncached.getHeaders()
    uncached.getHeaders()
    expect(reads).toBe(3)
  })

  test('real node request: raw pairs cached', async () => {
    const message = await new Promise<IncomingMessage>((resolve) => {
      const server = createServer((req, res) => { resolve(req); res.end() })
      servers.push(server)
      server.listen(0, '127.0.0.1', () => void fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { headers: { 'x-a': '1' } }))
    })
    const request = createNodeRequest(message)
    expect(request.getRawHeaders()).toBe(request.getRawHeaders())
    expect(request.getHeaderAll('x-a')).toEqual(['1'])
  })
})

describe('plugins on every adapter', () => {
  test.each(RUNTIMES)('%s: flatten collision warns at listen(); optionalDependency is enforced', async (runtime) => {
    const logger = new MemoryLogger()
    const a = Plugin.create({ name: 'a' }).config({ secret: 'a' })
    const b = Plugin.create({ name: 'b' }).config({ secret: 'b' })
    const app = new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger }).use(a).use(b)
    await listen(app, runtime)
    expect(logger.lines.filter((line) => line.startsWith('warn:Plugin context key collision'))).toHaveLength(1)

    const session = Plugin.create({ name: 'session' }).config<{ secrets?: string[] }>({}).optionalDependency('cookie', { requiresWhenAbsent: ['secrets'] })
    const lonely = new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger: new MemoryLogger() }).use(session)
    await expect(listen(lonely, runtime)).rejects.toBeInstanceOf(PluginConfigError)
  })
})

describe('Mixin.context through subclasses and upgrade()', () => {
  test('a user subclass and an upgraded object resolve the owning app', () => {
    class Target { hello() { return 'x' } }
    const registry = new ClassRegistry()
    registry.register(Mixin.into(Target).inject('hello', 'before', () => {}), 'owner')
    registry.bindContext((owner) => owner === 'owner' ? { n: 1 } : undefined)
    const Compiled = registry.get(Target)
    class Sub extends Compiled {}
    expect(Mixin.context(new Sub(), 'owner')).toEqual({ n: 1 })
    const upgraded = registry.upgrade(new Target())
    expect(Mixin.context(upgraded, 'owner')).toEqual({ n: 1 })
    expect(Mixin.context(Object.create(null) as object, 'owner')).toBeUndefined()
  })
})
