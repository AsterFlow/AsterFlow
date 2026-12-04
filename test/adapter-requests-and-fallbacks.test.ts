import { afterEach, describe, expect, test } from 'bun:test'
import { EventEmitter } from 'events'
import { createServer, type IncomingMessage, type Server as HttpServer } from 'http'
import { connect, type AddressInfo } from 'net'
import { PassThrough, Readable } from 'stream'
import { AsterFlow, Logger, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { UpgradeRegistry } from '../packages/adapter/src/controllers/UpgradeRegistry'
import { AdapterErrors } from '../packages/adapter/src/utils/errorHandler'
import { NodeServer } from '../packages/adapter/src/utils/NodeServer'
import { createBunRequest } from '../packages/request/src/adapters/bun'
import { createExpressRequest } from '../packages/request/src/adapters/express'
import { createFastifyRequest } from '../packages/request/src/adapters/fastify'
import { createNodeRequest } from '../packages/request/src/adapters/node'
import { Request as AsterRequest } from '../packages/request/src/controllers/Request'
import { HeaderMap } from '../packages/request/src/utils/headers'
import { IncomingBody } from '../packages/request/src/utils/IncomingBody'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { ResponseStream, ResponseStreamError } from '../packages/response/src/controllers/ResponseStream'
import { HttpErrorBody } from '../packages/response/src/utils/errorBody'
import { Method } from '../packages/router/src/index'

class QuietLogger extends Logger {
  readonly lines: string[] = []
  protected override createChild(): this {
    return this
  }

  protected override write(level: LogLevel, message: string): void {
    this.lines.push(`${level}:${message}`)
  }
}

const cleanup: Array<() => Promise<unknown> | unknown> = []
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn()
})

const decoder = new TextDecoder()

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  return await new Response(stream).text()
}

/** Structural `IncomingMessage` over a `PassThrough` (no server). */
function fakeMessage(headers: Record<string, string | string[]> = {}): IncomingMessage & PassThrough {
  return Object.assign(new PassThrough(), { headers, method: undefined, url: undefined, socket: { remoteAddress: '10.0.0.1' } }) as unknown as IncomingMessage & PassThrough
}

describe('Bun request adapter', () => {
  test('getBody parses JSON, falls back to text and to {} when empty', async () => {
    const json = createBunRequest(new Request('http://x/a?b=1', { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } }))
    expect(await json.getBody()).toEqual({ a: 1 })
    expect(await json.getBody()).toEqual({ a: 1 })
    expect(await createBunRequest(new Request('http://x/', { method: 'POST', body: 'plain' })).getBody()).toBe('plain')
    expect(await createBunRequest(new Request('http://x/')).getBody()).toEqual({})
    expect(json.getPathname()).toBe('/a?b=1')
    expect(json.getMethod()).toBe('POST')
  })

  test('getBody of a body that foreign code already consumed is {}', async () => {
    const raw = new Request('http://x/', { method: 'POST', body: 'x' })
    await raw.text()
    expect(await createBunRequest(raw).getBody()).toEqual({})
  })

  test('getBodyStream, getIp and getHeaders', async () => {
    const raw = new Request('http://x/', { method: 'POST', body: 'stream me', headers: { 'X-Multi': 'a' } })
    const server = { requestIP: () => ({ address: '127.0.0.9' }) } as unknown as Parameters<typeof createBunRequest>[2]
    const request = createBunRequest(raw, AsterRequest, server)
    expect(request.getIp()).toBe('127.0.0.9')
    expect(createBunRequest(raw).getIp()).toBeUndefined()
    expect(request.getHeaders()).toMatchObject({ 'x-multi': 'a' })
    expect(await readAll(request.getBodyStream()!)).toBe('stream me')
    expect(request.getBodyStream()).toBeNull()
  })

  test('a missing request throws', () => {
    expect(() => createBunRequest(undefined as unknown as Request)).toThrow('[BunAdapter] Request object is required')
  })
})

describe('Node-based request adapters', () => {
  test('every accessor works on node, express and fastify', async () => {
    const node = createNodeRequest(fakeMessage({ 'set-cookie': ['a=1', 'b=2'] }))
    expect(node.getHeaders()).toEqual({ 'set-cookie': 'a=1, b=2' })
    expect(node.getMethod()).toBe('GET')
    expect(node.getPathname()).toBe('/')
    expect(node.getIp()).toBe('10.0.0.1')

    const message = fakeMessage({ 'x-a': 'b' })
    message.end()
    const express = createExpressRequest(Object.assign(message, { body: undefined }) as never)
    expect(await express.getBody()).toEqual({})
    expect(express.getIp()).toBe('10.0.0.1')
    expect(express.getHeaders()).toEqual({ 'x-a': 'b' })
    expect(express.getMethod()).toBe('GET')
    expect(express.getPathname()).toBe('/')
    expect(await readAll(express.getBodyStream()!)).toBe('')

    const raw = fakeMessage({ 'x-f': 'y' })
    raw.end('form=1')
    const fastify = createFastifyRequest({ raw, headers: raw.headers, body: undefined, method: 'get', url: '/f' } as never)
    expect(await fastify.getBody()).toBe('form=1')
    expect(fastify.getIp()).toBe('10.0.0.1')
    expect(fastify.getHeaders()).toEqual({ 'x-f': 'y' })
    expect(fastify.getMethod()).toBe('GET')
    expect(fastify.getPathname()).toBe('/f')
    expect(await readAll(fastify.getBodyStream()!)).toBe('form=1')
  })

  test('HeaderMap.flatten joins repeated headers of a real Node request', async () => {
    const app = new AsterFlow({ driver: adapters.node, logger: new QuietLogger() })
      .controller(new Method({ path: '/headers' }).handler(({ request, response }) => response.success(request.getHeaders())))
    cleanup.push(() => app.close({ force: true }))
    await app.listen({ port: 0, host: '127.0.0.1' })
    const { port } = (app.driver.server as HttpServer).address() as AddressInfo

    const raw = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write('GET /headers HTTP/1.1\r\nHost: x\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\nX-Dup: 1\r\nX-Dup: 2\r\nConnection: close\r\n\r\n')
      })
      let data = ''
      socket.on('data', (chunk) => { data += chunk.toString() })
      socket.on('end', () => resolve(data))
      socket.on('error', reject)
    })
    const body = JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4).replace(/^[0-9a-f]+\r\n|\r\n0\r\n\r\n$/g, '')) as Record<string, string>
    expect(body['set-cookie']).toBe('a=1, b=2')
    expect(body['x-dup']).toBe('1, 2')
    expect(HeaderMap.flatten({ 'X-None': undefined, 'X-A': 'a' })).toEqual({ 'x-a': 'a' })
  })
})

describe('Request base', () => {
  test('optional base functions default to null/undefined and extend() merges', () => {
    const request = new AsterRequest({} as never, {
      getBody: async () => ({}),
      getHeaders: () => ({}),
      getMethod: () => 'GET',
      getPathname: () => '/'
    })
    expect(request.getBodyStream()).toBeNull()
    expect(request.getIp()).toBeUndefined()
    expect(request.extend({ tag: 1 }).tag).toBe(1)
  })
})

describe('IncomingBody', () => {
  test('toBytes copies pooled slices and keeps exclusive buffers zero-copy', () => {
    const pool = Buffer.from('hello world')
    const slice = pool.subarray(0, 5)
    const copied = IncomingBody.toBytes(slice)
    pool[0] = 0x4a
    expect(decoder.decode(copied)).toBe('hello')

    const exclusive = Buffer.from(new Uint8Array([1, 2, 3]).buffer)
    expect(IncomingBody.toBytes(exclusive).buffer).toBe(exclusive.buffer)
    expect(decoder.decode(IncomingBody.toBytes('txt'))).toBe('txt')
  })

  test('drain discards up to the limit and destroys the message above it', async () => {
    const small = fakeMessage()
    IncomingBody.drain(small, { cap: 4 })
    small.write('abc')
    small.end()
    await new Promise((resolve) => small.once('end', resolve))
    expect(small.readableEnded).toBe(true)

    const endless = fakeMessage()
    IncomingBody.drain(endless, { cap: 4, timeoutMs: 5 })
    endless.write('abcdef')
    await new Promise((resolve) => endless.once('close', resolve))
    expect(endless.destroyed).toBe(true)
    endless.emit('error', new Error('late'))
  })

  test('cancelling the stream drains the rest, up to 64 KiB by default', async () => {
    const message = fakeMessage()
    const stream = IncomingBody.stream(message)!
    const reader = stream.getReader()
    message.write('first')
    expect(decoder.decode((await reader.read()).value)).toBe('first')
    await reader.cancel()
    message.write(Buffer.alloc(64 * 1024 + 1))
    await new Promise((resolve) => message.once('close', resolve))
    expect(message.destroyed).toBe(true)
  })

  test('a stream error and a failed buffer reach the consumer', async () => {
    const message = fakeMessage()
    const reader = IncomingBody.stream(message)!.getReader()
    message.emit('error', new Error('socket'))
    await expect(reader.read()).rejects.toThrow('socket')
    await expect(readAll(IncomingBody.fromBuffer(Promise.reject(new Error('read failed'))))).rejects.toThrow('read failed')
    expect(await readAll(IncomingBody.fromBuffer(Promise.resolve(new Uint8Array())))).toBe('')
  })
})

describe('Response helpers', () => {
  test('file() sniffs or takes the content type and create() builds a response', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(new AsterResponse().file(png).getHeader('Content-Type')).toBe('image/png')
    expect(new AsterResponse().file(new Uint8Array([1]), 'x/y').getHeader('Content-Type')).toBe('x/y')
    expect(new AsterResponse().file(new Uint8Array([1])).getHeader('Content-Type')).toBe('application/octet-stream')
    expect(AsterResponse.create()).toBeInstanceOf(AsterResponse)
  })

  test('HttpErrorBody labels statuses and builds the internal body', () => {
    expect(HttpErrorBody.label(404)).toBe('NOT_FOUND')
    expect(HttpErrorBody.label(599)).toBe('HTTP_599')
    expect(HttpErrorBody.internal(42).details).toEqual({ reason: '42' })
    expect(HttpErrorBody.internal(new Error('boom')).details).toEqual({ reason: 'boom' })
    const env = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      expect(HttpErrorBody.internal(new Error('boom'))).toEqual({ error: 'INTERNAL_SERVER_ERROR', code: 'INTERNAL_ERROR', message: 'Internal server error' })
    } finally {
      process.env.NODE_ENV = env
    }
  })

  test('toWeb reports an iterable failure through onError', async () => {
    const errors: ResponseStreamError[] = []
    async function* failing() {
      yield 'a'
      throw new Error('broken')
    }
    const web = ResponseStream.toWeb(failing(), (err) => errors.push(err)) as ReadableStream<Uint8Array>
    await expect(readAll(web)).rejects.toThrow('broken')
    expect(errors).toHaveLength(1)
    expect(errors[0]!.aborted).toBe(false)
  })

  test('discard releases every kind of source and ignores failures', async () => {
    await ResponseStream.discard(new Blob(['x']))
    const locked = new ReadableStream()
    locked.getReader()
    await ResponseStream.discard(locked)
    const readable = Readable.from(['x'])
    await ResponseStream.discard(readable)
    expect(readable.destroyed).toBe(true)
    let returned = false
    await ResponseStream.discard({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }), return: async () => { returned = true; return { done: true, value: undefined } } }) })
    expect(returned).toBe(true)
    await ResponseStream.discard({ [Symbol.asyncIterator]: () => { throw new Error('gone') } })
  })

  test('ready() rejects with ENOENT for a missing Bun.file()', async () => {
    await expect(ResponseStream.ready(Bun.file('/nonexistent/core-runtime'))!).rejects.toThrow('ENOENT')
    expect(ResponseStream.ready(new Blob(['x']))).toBeUndefined()
  })
})

describe('Adapter fallbacks', () => {
  test('AdapterErrors converts values and logs without a logger', () => {
    const wrapped = AdapterErrors.toError('plain')
    expect(wrapped.message).toBe('plain')
    expect(wrapped.cause).toBe('plain')
    const original = console.error
    const printed: unknown[] = []
    console.error = (...args: unknown[]) => { printed.push(args[0]) }
    try {
      expect(AdapterErrors.toResponse(new Error('x')).getOutgoing().status).toBe(500)
    } finally {
      console.error = original
    }
    expect(printed).toEqual(['Unhandled exception in adapter:'])
    const thrown = new AsterResponse().status(418)
    expect(AdapterErrors.toResponse(thrown)).toBe(thrown)
    expect(AdapterErrors.missingHandler().getOutgoing().status).toBe(500)
    expect(AdapterErrors.bare().status).toBe(500)
  })

  test('reportStreamError logs aborts in debug and failures in error', () => {
    const logger = new QuietLogger()
    const app = new AsterFlow({ driver: adapters.node, logger })
    const driver = app.driver
    driver.reportStreamError(new ResponseStreamError('x', { cause: new Error('c'), aborted: true }))
    driver.reportStreamError(new ResponseStreamError('x', { cause: new Error('c'), aborted: false }))
    expect(logger.lines).toContain('error:Failed to stream the response body')
  })

  test('closeServer rejects on errors other than ERR_SERVER_NOT_RUNNING', async () => {
    const failing = { close: (cb: (err?: Error) => void) => cb(Object.assign(new Error('nope'), { code: 'EOTHER' })) } as unknown as HttpServer
    await expect(NodeServer.closeServer(failing)).rejects.toThrow('nope')
    const stopped = { close: (cb: (err?: Error) => void) => cb(Object.assign(new Error('x'), { code: 'ERR_SERVER_NOT_RUNNING' })) } as unknown as HttpServer
    await NodeServer.closeServer(stopped)
    const real = createServer()
    await new Promise<void>((resolve) => real.listen(0, '127.0.0.1', resolve))
    await NodeServer.closeServer(real)
  })

  test('refuse destroys a socket that is no longer writable', () => {
    const socket = Object.assign(new EventEmitter(), { writable: false, destroyed: false, destroy() { this.destroyed = true } })
    NodeServer.refuse(socket as never)
    expect(socket.destroyed).toBe(true)
  })

  test('UpgradeRegistry unsubscribe is idempotent and onChange can be removed', async () => {
    const registry = new UpgradeRegistry()
    let changes = 0
    const off = registry.onChange(() => { changes++ })
    const remove = registry.add(() => false)
    remove()
    remove()
    expect(changes).toBe(2)
    off()
    registry.add(() => true)
    expect(changes).toBe(2)
    expect(await registry.run({} as never)).toBe(true)
  })
})

describe('AsterFlow route registration', () => {
  test('middleware() registers controllers under a basePath and routes.list() lists them', () => {
    const app = new AsterFlow({ driver: adapters.node, logger: new QuietLogger() })
      .middleware({ basePath: '/api', controllers: [new Method({ path: '/a' }).handler(({ response }) => response.success({}))] })
    expect(app.routes.list().map((entry) => entry.path)).toContain('/api/a')
  })
})
