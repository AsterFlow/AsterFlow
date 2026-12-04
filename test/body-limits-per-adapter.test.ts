import { afterEach, describe, expect, jest, test } from 'bun:test'
import express from 'express'
import fastify, { type FastifyInstance } from 'fastify'
import { IncomingMessage, request as httpRequest, ServerResponse, type IncomingHttpHeaders, type Server as HttpServer } from 'http'
import { Socket, type AddressInfo } from 'net'
import { PassThrough } from 'stream'
import { z } from 'zod'
import { AsterFlow, Logger, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { createBunRequest } from '../packages/request/src/adapters/bun'
import { createExpressRequest } from '../packages/request/src/adapters/express'
import { createFastifyRequest } from '../packages/request/src/adapters/fastify'
import { createNodeRequest } from '../packages/request/src/adapters/node'
import { BodyTooLargeError } from '../packages/request/src/controllers/BodyReadError'
import { IncomingBody } from '../packages/request/src/utils/IncomingBody'
import { BodyParser } from '../packages/request/src/utils/BodyParser'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { Method, RouteInspector, Router } from '../packages/router/src/index'

class MemoryLogger extends Logger {
  protected override createChild(): this {
    return new MemoryLogger() as this
  }
  readonly lines: string[] = []
  protected override write(level: LogLevel, message: string): void {
    this.lines.push(`${level}:${message}`)
  }
}

type App = { listen: (...args: never[]) => Promise<void>, close(options?: { graceMs?: number }): Promise<void>, driver: AnyAdapter }

const apps: App[] = []
afterEach(async () => {
  // Bun's default (3000 + 1000 ms) stays below the hook's 5 s timeout.
  for (const app of apps.splice(0)) await app.close()
})

const httpUrl = (app: App) => `http://127.0.0.1:${((app.driver.server as HttpServer).address() as AddressInfo).port}`

function makeApp(driver: AnyAdapter, maxBodyBytes?: number) {
  return new AsterFlow({ driver, logger: new MemoryLogger(), maxBodyBytes })
}

async function listen(app: unknown, runtime: 'node' | 'express' | 'fastify' | 'bun', server?: unknown): Promise<string> {
  const target = app as App
  apps.push(target)
  if (runtime === 'node') await Reflect.apply(target.listen, target, [{ port: 0, host: '127.0.0.1' }])
  if (runtime === 'express') await Reflect.apply(target.listen, target, [server ?? express(), 0, '127.0.0.1'])
  if (runtime === 'fastify') await Reflect.apply(target.listen, target, [server ?? fastify(), { port: 0, host: '127.0.0.1' }, () => {}])
  if (runtime === 'bun') {
    await Reflect.apply(target.listen, target, [{ port: 0, hostname: '127.0.0.1' }])
    return (target.driver.server as unknown as Bun.Server<unknown>).url.origin
  }
  return httpUrl(target)
}

/** Fastify without a body parser: the payload reaches AsterFlow raw. */
function bareFastify(): FastifyInstance {
  const server = fastify()
  server.removeAllContentTypeParsers()
  server.addContentTypeParser('*', (_req, _payload, done) => done(null))
  return server
}

/** Raw HTTP request: `chunks` without Content-Length becomes chunked; asynchronous write (large bodies). */
function raw(url: string, options: { method?: string, headers?: Record<string, string>, chunks?: Array<string | Buffer> } = {}) {
  return new Promise<{ status: number, headers: IncomingHttpHeaders, body: string }>((resolve, reject) => {
    let answered = false
    const req = httpRequest(url, { method: options.method ?? 'GET', headers: options.headers }, (res) => {
      answered = true
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    // A server that closes after the 413 may cause EPIPE on write: the response has already arrived.
    req.on('error', (err) => { if (!answered) reject(err) })
    const chunks = [...(options.chunks ?? [])]
    const next = () => {
      const chunk = chunks.shift()
      if (chunk === undefined) return req.end()
      req.write(chunk, () => setImmediate(next))
    }
    next()
  })
}

function fakeMessage(headers: Record<string, string> = {}): IncomingMessage {
  const message = new PassThrough() as unknown as IncomingMessage
  message.headers = headers
  return message
}

const schemaRoute = () => new Method({ path: '/echo', methods: ['post'] })
  .schema(z.object({ a: z.string() }))
  .handler(({ response, schema }) => response.success(schema))

describe('HEAD Content-Length on every adapter', () => {
  test.each(['express', 'fastify'] as const)('%s: HEAD has the GET length and no body', async (runtime) => {
    const app = makeApp(adapters[runtime]).controller(new Method({ path: '/item' }).handler(({ response }) => response.success({ ok: true })))
    const url = await listen(app, runtime)
    const head = await raw(`${url}/item`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers['content-length']).toBe('11')
    expect(head.body).toBe('')
  })

  test('bun: HEAD has the GET length and no body', async () => {
    const app = makeApp(adapters.bun).controller(new Method({ path: '/item' }).handler(({ response }) => response.success({ ok: true })))
    const url = await listen(app, 'bun')
    const get = await fetch(`${url}/item`)
    const length = (await get.arrayBuffer()).byteLength
    const head = await fetch(`${url}/item`, { method: 'HEAD' })
    expect(head.headers.get('content-length')).toBe(String(length))
    expect(await head.text()).toBe('')
  })

  test('toResponse/toServerResponse drop the body on HEAD themselves', async () => {
    const response = new AsterResponse().success({ ok: true })
    const head = response.toResponse({ method: 'head' })
    expect(head.body).toBeNull()
    expect(head.headers.get('content-length')).toBe('11')
    const encoded = new AsterResponse().setHeader('Content-Encoding', 'gzip').success('x').toResponse({ method: 'HEAD' })
    expect(encoded.headers.get('content-length')).toBeNull()
    const bytes = new AsterResponse().file(new Uint8Array([1, 2, 3])).toResponse({ method: 'HEAD' })
    expect(bytes.headers.get('content-length')).toBe('3')

    const req = new IncomingMessage(new Socket())
    req.method = 'HEAD'
    const output = new ServerResponse(req)
    const ended: unknown[] = []
    output.end = ((chunk?: unknown) => { ended.push(chunk); return output }) as never
    new AsterResponse().success('hello').toServerResponse(output)
    expect(ended).toEqual([undefined])
    expect(output.getHeader('content-length')).toBe('5')
  })

  test('HEAD 204/304 serialize without body or default Content-Type', () => {
    for (const response of [new AsterResponse().notModified(), new AsterResponse().noContent(undefined)]) {
      const head = response.toResponse({ method: 'HEAD' })
      expect(head.body).toBeNull()
      expect(head.headers.get('content-type')).toBeNull()
    }
  })
})

describe('maxBodyBytes on Express and Fastify getBody()', () => {
  test('express without a body parser: 413 for declared and chunked, ok at the limit', async () => {
    const app = makeApp(adapters.express, 16).controller(schemaRoute())
    const url = await listen(app, 'express')
    const json = { 'content-type': 'application/json' }
    const ok = await raw(`${url}/echo`, { method: 'POST', headers: json, chunks: ['{"a":"1234567"}'] })
    expect(ok.status).toBe(200)
    expect(JSON.parse(ok.body)).toEqual({ a: '1234567' })
    const chunked = await raw(`${url}/echo`, { method: 'POST', headers: json, chunks: ['{"a":"1234', '5678901234567890"}'] })
    expect(chunked.status).toBe(413)
    expect(JSON.parse(chunked.body)).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' })
    expect(chunked.headers.connection).toBe('close')
    const declared = await raw(`${url}/echo`, { method: 'POST', headers: { ...json, 'content-length': '40' }, chunks: ['{"a":"12345678901234567890123456789012"}'] })
    expect(declared.status).toBe(413)
  })

  test('express with a parser: string bodies and Content-Length are checked', async () => {
    const server = express()
    server.use(express.text({ type: 'text/plain' }))
    const app = makeApp(adapters.express, 8)
      .controller(new Method({ path: '/text', methods: ['post'] }).handler(async ({ request, response }) => response.success(String(await request.getBody()))))
    const url = await listen(app, 'express', server)
    expect((await raw(`${url}/text`, { method: 'POST', headers: { 'content-type': 'text/plain' }, chunks: ['1234'] })).body).toBe('1234')
    // Chunked (no Content-Length) already parsed as a string: measured in bytes.
    expect((await raw(`${url}/text`, { method: 'POST', headers: { 'content-type': 'text/plain' }, chunks: ['12345', '67890'] })).status).toBe(413)
  })

  test('fastify without a body parser: 413 for chunked bodies', async () => {
    const app = makeApp(adapters.fastify, 16).controller(schemaRoute())
    const url = await listen(app, 'fastify', bareFastify())
    const json = { 'content-type': 'application/json' }
    expect((await raw(`${url}/echo`, { method: 'POST', headers: json, chunks: ['{"a":"1234567"}'] })).status).toBe(200)
    const chunked = await raw(`${url}/echo`, { method: 'POST', headers: json, chunks: ['{"a":"1234', '5678901234567890"}'] })
    expect(chunked.status).toBe(413)
    expect(JSON.parse(chunked.body)).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' })
  })

  test('fastify with its parser: maxBodyBytes becomes the route bodyLimit (413 before buffering)', async () => {
    const app = makeApp(adapters.fastify, 16).controller(schemaRoute())
    const url = await listen(app, 'fastify')
    const json = { 'content-type': 'application/json' }
    expect((await raw(`${url}/echo`, { method: 'POST', headers: json, chunks: ['{"a":"1234567"}'] })).status).toBe(200)
    expect((await raw(`${url}/echo`, { method: 'POST', headers: json, chunks: ['{"a":"1234', '5678901234567890"}'] })).status).toBe(413)
  })

  test('structural requests give their parsed body, or {}', async () => {
    const message = fakeMessage()
    const express = createExpressRequest({ body: undefined, headers: {}, socket: undefined, method: 'get', url: '/' } as never)
    expect(await express.getBody()).toEqual({})
    const fast = createFastifyRequest({ body: { a: 1 }, headers: {}, raw: message, method: 'post', url: '/' } as never)
    expect(await fast.getBody()).toEqual({ a: 1 })
    const noRaw = createFastifyRequest({ body: undefined, headers: {}, method: 'get', url: '/' } as never)
    expect(await noRaw.getBody()).toEqual({})
    expect(noRaw.getBodyStream()).toBeNull()
  })
})

describe('express and fastify bodies', () => {
  const request = (message: IncomingMessage, fields: { body?: unknown, rawBody?: unknown } = {}) => {
    const created = createExpressRequest(Object.assign(message, { body: undefined, ...fields }) as never)
    created.limits = { maxBodyBytes: 10 }
    return created
  }

  test('a body parsed by the framework is used as it is, checked by what is known of its size', async () => {
    const parsed = request(fakeMessage({ 'content-length': '5' }), { body: { a: 1 } })
    expect(await parsed.getBody()).toEqual({ a: 1 })
    await expect(request(fakeMessage(), { body: { a: 1 }, rawBody: Buffer.alloc(20) }).getBody()).rejects.toBeInstanceOf(BodyTooLargeError)
    await expect(request(fakeMessage({ 'content-length': '11' }), { body: { a: 1 } }).getBody()).rejects.toBeInstanceOf(BodyTooLargeError)
  })

  test('a JSON null parsed by the framework stays null', async () => {
    const ended = fakeMessage()
    ;(ended as unknown as PassThrough).resume()
    ;(ended as unknown as PassThrough).end('null')
    await new Promise((resolve) => ended.once('end', resolve))
    expect(await request(ended, { body: null }).getBody()).toBeNull()
  })

  test('without a parser the body is read once, parsed by Content-Type and replayed', async () => {
    const message = fakeMessage({ 'content-type': 'application/x-www-form-urlencoded' })
    const form = request(message)
    const first = form.getBody()
    ;(message as unknown as PassThrough).end('a=1')
    expect(await first).toEqual({ a: '1' })
    expect(form.getBody()).toBe(first)
    expect(await new Response(form.getBodyStream()).text()).toBe('a=1')
    expect(() => BodyParser.parse(new TextEncoder().encode('{'), 'application/json')).toThrow('not valid JSON')
    expect(BodyParser.parse(new TextEncoder().encode('t'), undefined)).toBe('t')
  })

  test('getBody() after getBodyStream() rejects instead of giving an empty body', async () => {
    const message = fakeMessage()
    const claimed = request(message)
    expect(claimed.getBodyStream()).toBeInstanceOf(ReadableStream)
    await expect(claimed.getBody()).rejects.toThrow('already taken by getBodyStream()')
  })
})

describe('Bun getBody() with maxBodyBytes', () => {
  test('reads the original body (no clone), cancels the source over the limit and re-delivers bytes', async () => {
    let cancelled = false
    let sent = 0
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent++
        controller.enqueue(new Uint8Array(8))
      },
      cancel() { cancelled = true }
    })
    const request = createBunRequest(new Request('http://x/', { method: 'POST', body: source, duplex: 'half' } as RequestInit))
    request.limits = { maxBodyBytes: 20 }
    await expect(request.getBody() as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
    expect(cancelled).toBe(true)
    expect(sent).toBeLessThan(10)

    const ok = createBunRequest(new Request('http://x/', { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } }))
    ok.limits = { maxBodyBytes: 100 }
    expect(await ok.getBody()).toEqual({ a: 1 })
    expect(await new Response(ok.getBodyStream()).text()).toBe('{"a":1}')
  })

  test('getBodyStream is limited on Bun (raw body route)', async () => {
    const route = RouteInspector.extend(new Method({ path: '/raw', methods: ['post'] }), { rawBody: true }).handler(async ({ request, response }) => {
      try {
        return response.success(await new Response(request.getBodyStream()).text())
      } catch (err) {
        return response.status(413).send(BodyTooLargeError.is(err) ? 'too large' : 'other')
      }
    })
    const url = await listen(makeApp(adapters.bun, 8).controller(route), 'bun')
    const post = (chunks: string[]) => fetch(`${url}/raw`, {
      method: 'POST',
      body: new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk)); controller.close() } }),
      duplex: 'half',
      // A hang fails fast with a clear message, instead of the test's 5s timeout.
      signal: AbortSignal.timeout(3000)
    } as RequestInit).then((res) => res.text(), (err: unknown) => `request failed: ${String(err)}`)
    expect(await post(['1234'])).toBe('1234')
    expect(await post(['12345', '67890'])).toBe('too large')
  })
})

describe('Node body reading', () => {
  test('a large chunked upload over the limit gets a 413, not a reset', async () => {
    const url = await listen(makeApp(adapters.node, 1024).controller(schemaRoute()), 'node')
    const big = Buffer.alloc(100 * 1024, 'a')
    const res = await raw(`${url}/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, chunks: [big, big, big] })
    expect(res.status).toBe(413)
  })

  test('the read timeout detaches listeners and drains the message', async () => {
    jest.useFakeTimers()
    try {
      const message = fakeMessage()
      const request = createNodeRequest(message)
      request.limits = { bodyTimeoutMs: 2000 }
      const pending = request.getBody()
      const before = message.listenerCount('end')
      jest.advanceTimersByTime(2000)
      await expect(pending).rejects.toMatchObject({ code: 'BODY_TIMEOUT', timeoutMs: 2000 })
      expect(message.listenerCount('end')).toBeLessThan(before)
      // The drain replaced the 'data' listener: nothing else goes to `chunks`.
      expect(message.listenerCount('data')).toBe(1)
    } finally {
      jest.useRealTimers()
    }
  })

  test('drain pauses above the limit and destroys only after the grace period', async () => {
    const socket = new Socket()
    const message = new IncomingMessage(socket)
    Object.assign(message, { _read: () => undefined })
    IncomingBody.drain(message, { cap: 2, timeoutMs: 10 })
    message.push('abcdef')
    await new Promise((resolve) => setImmediate(resolve))
    expect(message.destroyed).toBe(false)
    if (!message.destroyed) await new Promise((resolve) => message.once('close', resolve))
    expect(message.destroyed).toBe(true)
    socket.emit('close')
  })
})

describe('router coverage', () => {
  test('Router.type() and Method.type()', () => {
    const router = new Router({ path: '/r' })
    const route = router.type('post')
    expect(RouteInspector.inspect(route).methods).toEqual(['post'])
    expect(RouteInspector.inspect(router).routes).toContain(route)
    expect(RouteInspector.inspect(Method.type(Method.PUT)).methods).toEqual(['put'])
  })
})
