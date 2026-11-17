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
import { createNodeRequest, NodeBody } from '../packages/request/src/adapters/node'
import { BodyLimit, BodyTooLargeError } from '../packages/request/src/utils/BodyLimit'
import { IncomingBody } from '../packages/request/src/utils/IncomingBody'
import { ParsedBody } from '../packages/request/src/utils/ParsedBody'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { Method, Router } from '../packages/router/src/index'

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
  // Padrão do Bun (3000 + 1000 ms) fica abaixo do timeout de 5 s do hook.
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

/** Fastify sem parser de corpo: o payload chega cru ao AsterFlow. */
function bareFastify(): FastifyInstance {
  const server = fastify()
  server.removeAllContentTypeParsers()
  server.addContentTypeParser('*', (_req, _payload, done) => done(null))
  return server
}

/** Pedido HTTP cru: `chunks` sem Content-Length vira chunked; escrita assíncrona (corpos grandes). */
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
    // Um servidor que fecha depois do 413 pode dar EPIPE na escrita: a resposta já veio.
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

  test('101/103 and HEAD 204/304 serialize without body or default Content-Type', () => {
    for (const status of [101, 103] as const) {
      const outgoing = new AsterResponse().status(status as never).send('x' as never).getOutgoing()
      expect(outgoing.body).toBeNull()
      expect(outgoing.headers.get('content-type')).toBeNull()
    }
    expect(() => new AsterResponse().status(103 as never).send(undefined as never).toResponse()).toThrow()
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
    // Chunked (sem Content-Length) já parseado como string: medido em bytes.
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

  test('without maxBodyBytes the old behaviour is kept (body ?? {})', async () => {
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

describe('ParsedBody', () => {
  test('framework(): parsed bodies, rawBody, consumed streams, empty and cached bytes', async () => {
    const parsed = ParsedBody.framework(fakeMessage({ 'content-length': '5' }), 'X', () => ({ body: { a: 1 }, limit: 10 }))
    expect(await parsed.getBody()).toEqual({ a: 1 })
    const big = ParsedBody.framework(fakeMessage(), 'X', () => ({ body: { a: 1 }, rawBody: Buffer.alloc(20), limit: 10 }))
    expect(() => big.getBody()).toThrow(BodyTooLargeError)

    const consumed = fakeMessage()
    IncomingBody.stream(consumed)
    expect(ParsedBody.framework(consumed, 'X', () => ({ body: undefined, limit: 10 })).getBody()).rejects.toThrow('already consumed by getBodyStream()')
    const ended = fakeMessage()
    const endedP = new Promise((resolve) => ended.once('end', resolve))
    ;(ended as unknown as PassThrough).resume()
    ;(ended as unknown as PassThrough).end()
    await endedP
    expect(await ParsedBody.framework(ended, 'X', () => ({ body: undefined, limit: 10 })).getBody()).toEqual({})

    const empty = fakeMessage()
    const emptyBody = ParsedBody.framework(empty, 'X', () => ({ body: undefined, limit: 10 }))
    const pending = emptyBody.getBody()
    ;(empty as unknown as PassThrough).end()
    expect(await pending).toEqual({})

    const message = fakeMessage({ 'content-type': 'application/x-www-form-urlencoded' })
    const form = ParsedBody.framework(message, 'X', () => ({ body: undefined, limit: 100 }))
    const first = form.getBody()
    ;(message as unknown as PassThrough).end('a=1')
    expect(await first).toEqual({ a: '1' })
    expect(form.getBody()).toBe(first)
    expect(await new Response(form.getBodyStream()).text()).toBe('a=1')

    expect(() => ParsedBody.parse(new TextEncoder().encode('{'), 'application/json', 'X')).toThrow('[X] Failed to parse body as application/json')
    expect(ParsedBody.parse(new TextEncoder().encode('t'), '', 'X')).toBe('t')
    expect(() => BodyLimit.checkParsed(new Uint8Array(5), 4)).toThrow(BodyTooLargeError)
    expect(() => BodyLimit.checkParsed('abcd', 4)).not.toThrow()
    expect(() => BodyLimit.checkParsed({ a: 1 }, 0)).not.toThrow()
    expect(() => BodyLimit.checkParsed('abcdef', undefined)).not.toThrow()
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
    request.maxBodyBytes = 20
    await expect(request.getBody() as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
    expect(cancelled).toBe(true)
    expect(sent).toBeLessThan(10)

    const ok = createBunRequest(new Request('http://x/', { method: 'POST', body: '{"a":1}' }))
    ok.maxBodyBytes = 100
    expect(await ok.getBody()).toEqual({ a: 1 })
    expect(await new Response(ok.getBodyStream()).text()).toBe('{"a":1}')
  })

  test('getBodyStream is limited on Bun (raw body route)', async () => {
    const route = new Method({ path: '/raw', methods: ['post'] }).extend({ rawBody: true }).handler(async ({ request, response }) => {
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
      // Um travamento falha rápido com mensagem clara, em vez do timeout de 5s do teste.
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
    const previous = NodeBody.timeoutMs
    NodeBody.timeoutMs = 2000
    jest.useFakeTimers()
    try {
      const message = fakeMessage()
      const pending = createNodeRequest(message).getBody()
      const before = message.listenerCount('end')
      jest.advanceTimersByTime(2000)
      await expect(pending).rejects.toThrow('[NodeAdapter] Request body read timeout (2s)')
      expect(message.listenerCount('end')).toBeLessThan(before)
      // O drain substituiu o listener de 'data': nada mais vai para `chunks`.
      expect(message.listenerCount('data')).toBe(1)
    } finally {
      jest.useRealTimers()
      NodeBody.timeoutMs = previous
    }
  })

  test('drain pauses above the limit and destroys only after the grace period', async () => {
    const previous = IncomingBody.drainGraceMs
    IncomingBody.drainGraceMs = 10
    try {
      const socket = new Socket()
      const message = new IncomingMessage(socket)
      Object.assign(message, { _read: () => undefined })
      IncomingBody.drain(message, 2)
      message.push('abcdef')
      await new Promise((resolve) => setImmediate(resolve))
      expect(message.destroyed).toBe(false)
      // o timer de grace faz parte do comportamento testado; espera o evento 'close' em vez de sleep fixo
      if (!message.destroyed) await new Promise((resolve) => message.once('close', resolve))
      expect(message.destroyed).toBe(true)
      socket.emit('close')
    } finally {
      IncomingBody.drainGraceMs = previous
    }
  })
})

describe('router coverage', () => {
  test('Router.type() and Method.type()', () => {
    const router = new Router({ path: '/r' })
    const route = router.type('post')
    expect(route.methods).toEqual(['post'])
    expect(router.routes).toContain(route)
    expect(Method.type(Method.PUT).methods).toEqual(['put'])
  })
})
