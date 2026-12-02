import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import { createReadStream } from 'fs'
import { createServer, request as httpRequest, type IncomingMessage, type Server as HttpServer } from 'http'
import { connect, type AddressInfo } from 'net'
import { Readable } from 'stream'
import { z } from 'zod'
import { AsterFlow, Logger, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { Adapter } from '../packages/adapter/src/controllers/Adapter'
import { Runtime, type AnyAdapter, type ServerHandle } from '../packages/adapter/src/types/adapter'
import { AdapterErrors } from '../packages/adapter/src/utils/errorHandler'
import { NodeServer } from '../packages/adapter/src/utils/NodeServer'
import { Mixin } from '../packages/plugin/src/mixin/Mixin'
import { Plugin } from '../packages/plugin/src/controllers/Plugin'
import { IncomingBody } from '../packages/request/src/utils/IncomingBody'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { ResponseStream } from '../packages/response/src/controllers/ResponseStream'
import { Method, Middleware, RouteInspector } from '../packages/router/src/index'

class MemoryLogger extends Logger {
  readonly lines: string[]

  constructor(scope?: string, lines: string[] = []) {
    super(scope)
    this.lines = lines
  }

  protected override createChild(scope: string): this {
    return new MemoryLogger(scope, this.lines) as this
  }

  protected override write(level: LogLevel, message: string): void {
    this.lines.push(`${level}:${message}`)
  }

  /** Resolves on the first line equal to `line` (already written or future), without timer polling. */
  waitFor(line: string): Promise<void> {
    const lines = this.lines
    return new Promise((resolve) => {
      if (lines.includes(line)) return resolve()
      const push = lines.push.bind(lines)
      lines.push = (...items: string[]) => {
        const size = push(...items)
        if (items.includes(line)) {
          lines.push = push
          resolve()
        }
        return size
      }
    })
  }
}

const cleanup: Array<() => Promise<unknown> | unknown> = []
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn()
})

const decoder = new TextDecoder()

/** Generator of unknown length. */
async function* parts(...values: string[]) {
  for (const value of values) yield value
}

/** Externally controllable `Promise` (signal between handler and test). */
function signal<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

/** App seen without the concrete runtime. */
interface LooseApp {
  listen(...args: unknown[]): Promise<void>
  close(options?: { force?: boolean }): Promise<void>
  driver: Adapter<Runtime.Node>
}

interface Target {
  name: string
  driver: AnyAdapter
  listen(app: LooseApp): Promise<string>
}

const httpUrl = (server: HttpServer) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const targets: Target[] = [
  {
    name: 'node',
    driver: adapters.node,
    async listen(app) {
      await app.listen({ port: 0, host: '127.0.0.1' })
      return httpUrl(app.driver.server as HttpServer)
    }
  },
  {
    name: 'express',
    driver: adapters.express,
    async listen(app) {
      await Reflect.apply(app.listen, app, [express(), 0, '127.0.0.1'])
      return httpUrl(app.driver.server as HttpServer)
    }
  },
  {
    name: 'fastify',
    driver: adapters.fastify,
    async listen(app) {
      await Reflect.apply(app.listen, app, [fastify(), { port: 0, host: '127.0.0.1' }, () => {}])
      return httpUrl(app.driver.server as HttpServer)
    }
  },
  {
    name: 'bun',
    driver: adapters.bun,
    async listen(app) {
      await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
      return (app.driver.server as unknown as Bun.Server<unknown>).url.origin
    }
  }
]

function makeApp(driver: AnyAdapter, logger = new MemoryLogger()) {
  const app = new AsterFlow({ driver: driver as Adapter<Runtime.Node>, logger })
  cleanup.push(() => app.close({ force: true }))
  return app
}

describe('AsterResponse body headers', () => {
  test('re-streaming over a Blob drops the stale Content-Length', () => {
    const response = new AsterResponse().stream(new Blob(['hello world']))
    expect(response.getHeader('Content-Length')).toBe('11')

    response.stream(parts('a', 'b'))
    expect(response.getHeader('Content-Length')).toBeUndefined()
    expect(response.getOutgoing().headers.get('content-length')).toBeNull()
    expect(response.getHeader('Content-Type')).toBe('application/octet-stream')
  })

  test('send() over a stream drops the stale Content-Length and the default Content-Type', () => {
    const response = new AsterResponse().stream(parts('x'), { length: 1 })
    response.send('x')
    expect(response.getHeader('Content-Length')).toBeUndefined()
    expect(response.getHeader('Content-Type')).toBeUndefined()
    expect(response.getOutgoing().headers.get('content-type')).toBe('text/plain')

    const blob = new AsterResponse().stream(new Blob(['<p>'], { type: 'text/html' }))
    blob.json({ ok: true })
    expect(blob.getHeader('Content-Type')).toBe('application/json')
    expect(blob.getHeader('Content-Length')).toBeUndefined()
  })

  test('an explicit Content-Type survives a later send(); the same body keeps Content-Length', () => {
    const response = new AsterResponse().stream(parts('x'), { contentType: 'text/csv' })
    response.send('x')
    expect(response.getHeader('Content-Type')).toBe('text/csv')

    const fixed = new AsterResponse().setHeader('Content-Length', '5').send('hello')
    fixed.send('hello')
    expect(fixed.getHeader('Content-Length')).toBe('5')
  })

  test('stream() falls back to the Content-Type already set and keeps a single casing', () => {
    const response = new AsterResponse().setHeader('Content-Type', 'text/csv').stream(parts('a,b'))
    expect(response.getHeader('Content-Type')).toBe('text/csv')
    response.send('a,b')
    expect(response.getHeader('Content-Type')).toBe('text/csv')

    const lower = new AsterResponse()
    lower.context.header['content-type'] = 'text/csv'
    lower.stream(parts('a'))
    expect(Object.keys(lower.context.header).filter((key) => key.toLowerCase() === 'content-type')).toEqual(['Content-Type'])
    expect(lower.getHeader('content-type')).toBe('text/csv')

    // The Blob's own type wins over the previous header.
    const typed = new AsterResponse().setHeader('Content-Type', 'text/csv').stream(new Blob(['x'], { type: 'image/png' }))
    expect(typed.getHeader('Content-Type')).toBe('image/png')
  })

  test('a binary body honours a lower-case content-type set by the user', () => {
    const response = new AsterResponse().send(new Uint8Array([1, 2]) as never)
    response.context.header['content-type'] = 'image/png'
    expect(response.getOutgoing().headers.get('content-type')).toBe('image/png')
  })

  test('replaceBody() keeps status, headers and every cookie; drops the stale Content-Length', async () => {
    const response = new AsterResponse().status(201)
      .setHeader('Content-Type', 'text/plain')
      .setHeader('X-Frame-Options', 'DENY')
      .setCookie('a', '1')
      .setCookie('b', '2')
      .stream(new Blob(['hello world']), { contentType: 'text/plain' })

    const { body } = response.getOutgoing()
    const replaced = response.replaceBody(parts('compressed')).setHeader('Content-Encoding', 'gzip')
    expect(replaced as unknown).toBe(response)
    expect(body).toBeInstanceOf(Blob)

    const sent = response.toResponse()
    expect(sent.status).toBe(201)
    expect(sent.headers.get('content-type')).toBe('text/plain')
    expect(sent.headers.get('content-length')).toBeNull()
    expect(sent.headers.get('content-encoding')).toBe('gzip')
    expect(sent.headers.get('x-frame-options')).toBe('DENY')
    expect(sent.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    expect(await sent.text()).toBe('compressed')
  })

  test('replaceBody() with a plain body', async () => {
    const response = new AsterResponse().setHeader('Content-Type', 'text/html').stream(parts('x'), { length: 1 })
    response.replaceBody('<p>hi</p>')
    expect(response.getHeader('Content-Length')).toBeUndefined()
    expect(response.getHeader('Content-Type')).toBe('text/html')
    expect(await response.toResponse().text()).toBe('<p>hi</p>')

    response.replaceBody(new Uint8Array([104, 105]), { contentType: 'text/plain', length: 2 })
    expect(response.getHeader('Content-Type')).toBe('text/plain')
    expect(response.getHeader('Content-Length')).toBe('2')
    expect(await response.toResponse().text()).toBe('hi')
  })
})

describe('AsterResponse transport edge cases', () => {
  test('toResponse({ method: "HEAD" }) releases a stream body without reading it', async () => {
    const closed = signal()
    let read = false
    async function* source() {
      try {
        read = true
        yield 'never'
      } finally {
        closed.resolve()
      }
    }
    const iterator = source()
    // Generator started and paused at `yield`: the discard's `return()` runs the `finally`.
    await iterator.next()
    read = false
    const sent = new AsterResponse().stream(iterator).toResponse({ method: 'head' })
    expect(await sent.text()).toBe('')
    await closed.promise
    expect(read).toBe(false)
  })

  test('ResponseStream.ready() is synchronous for sources that are already open', () => {
    expect(ResponseStream.ready(parts('x'))).toBeUndefined()
    expect(ResponseStream.ready(new Blob(['x']))).toBeUndefined()
  })

  test('a lazily opened file that fails becomes a clean 500 instead of a truncated 200 (node)', async () => {
    const app = makeApp(adapters.node)
      .controller(new Method({ path: '/missing' }).handler(({ response }) => response.stream(createReadStream('/definitely/not/here.txt'))))
      .controller(new Method({ path: '/present' }).handler(({ response }) => response.stream(createReadStream(import.meta.path), { contentType: 'text/plain' })))
      .controller(new Method({ path: '/bun-missing' }).handler(({ response }) => response.stream(Bun.file('/definitely/not/here.txt'))))
      .controller(new Method({ path: '/bun-present' }).handler(({ response }) => response.stream(Bun.file(import.meta.path))))
    await app.listen({ port: 0, host: '127.0.0.1' })
    const url = httpUrl(app.driver.server!)

    const missing = await fetch(`${url}/missing`)
    expect(missing.status).toBe(500)
    expect(await missing.json()).toEqual(expect.objectContaining({ code: 'INTERNAL_ERROR' }))

    const present = await fetch(`${url}/present`)
    expect(present.status).toBe(200)
    expect(await present.text()).toContain('response-bodies-and-live-uploads')

    const bunMissing = await fetch(`${url}/bun-missing`)
    expect(bunMissing.status).toBe(500)
    const bunPresent = await fetch(`${url}/bun-present`)
    expect(bunPresent.status).toBe(200)
    expect(await bunPresent.text()).toContain('response-bodies-and-live-uploads')
  })
})

describe('IncomingBody.stream()', () => {
  /** `Readable` acting as an `IncomingMessage` (same stream interface). */
  function message(...chunks: Array<string | Buffer>) {
    return Readable.from(chunks, { objectMode: false }) as unknown as IncomingMessage
  }

  async function text(stream: ReadableStream<Uint8Array>) {
    let out = ''
    for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) out += decoder.decode(chunk)
    return out
  }

  test('reads string chunks (setEncoding) and buffers with backpressure', async () => {
    const source = message(Buffer.from('ab'), Buffer.from('cd'))
    source.setEncoding('utf8')
    expect(await text(IncomingBody.stream(source)!)).toBe('abcd')
    expect(IncomingBody.stream(source)).toBeNull()
  })

  test('a source error errors the stream', async () => {
    const source = new Readable({ read() { this.destroy(new Error('socket hang up')) } }) as unknown as IncomingMessage
    await expect(text(IncomingBody.stream(source)!)).rejects.toThrow('socket hang up')
  })

  test('cancel() drains the message instead of destroying it; late errors are ignored', async () => {
    let pushed = 0
    // `autoDestroy: false`, like an `IncomingMessage` whose socket stays alive.
    const source = new Readable({
      autoDestroy: false,
      read() {
        pushed++
        this.push(pushed < 4 ? Buffer.from(`chunk${pushed}`) : null)
      }
    })
    const stream = IncomingBody.stream(source as unknown as IncomingMessage)!
    const reader = stream.getReader()
    expect(decoder.decode((await reader.read()).value)).toBe('chunk1')
    await reader.cancel()
    await new Promise((resolve) => source.once('end', resolve))
    expect(source.destroyed).toBe(false)
    source.emit('error', new Error('late'))
  })
})

describe('streaming request bodies', () => {
  /** Two-part upload: the second part is only sent after `first` resolves. */
  function upload(url: string, path: string, first: Promise<void>): Promise<{ status: number, body: string }> {
    const { hostname, port } = new URL(url)
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: hostname, port, path, method: 'POST', headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' } }, (res) => {
        let body = ''
        res.on('data', (chunk: Buffer) => { body += chunk.toString() })
        res.on('end', () => resolve({ status: res.statusCode!, body }))
      })
      req.on('error', reject)
      req.write('first-')
      void first.then(() => req.end('second'))
    })
  }

  async function drain(stream: ReadableStream<Uint8Array>, gotFirst: () => void) {
    const reader = stream.getReader()
    let text = decoder.decode((await reader.read()).value)
    gotFirst()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return text
      text += decoder.decode(value)
    }
  }

  test('a rawBody route gets the live stream before the upload finished (node)', async () => {
    const first = signal()
    const seen: { didRead?: boolean, schema?: unknown, middleware?: unknown } = {}
    const route = RouteInspector.extend(new Method({ path: '/upload', methods: ['post'] })
      .use(new Middleware({ name: 'peek', onRun: ({ schema, next }) => {
        seen.middleware = schema
        return next({})
      } }))
      .schema(z.object({ never: z.string() })), { rawBody: true })
      .handler(async ({ request, response, schema }) => {
        seen.schema = schema
        seen.didRead = (request.raw as unknown as IncomingMessage).readableDidRead
        const text = await drain(request.getBodyStream()!, first.resolve)
        return response.success({ text })
      })
    const app = makeApp(adapters.node).controller(route)
    await app.listen({ port: 0, host: '127.0.0.1' })

    const sent = await upload(httpUrl(app.driver.server!), '/upload', first.promise)
    expect(sent.status).toBe(200)
    expect(JSON.parse(sent.body)).toEqual({ text: 'first-second' })
    expect(seen).toEqual({ didRead: false, schema: undefined, middleware: undefined })
  })

  test('an onRequest hook can claim the live stream (node)', async () => {
    const first = signal()
    let didRead: boolean | undefined
    const app = makeApp(adapters.node).use(Plugin.create({ name: 'proxy' }).on('onRequest', async ({ request, response }) => {
      didRead = (request.raw as unknown as IncomingMessage).readableDidRead
      const text = await drain(request.getBodyStream()!, first.resolve)
      return response.success({ text })
    }))
    await app.listen({ port: 0, host: '127.0.0.1' })

    const sent = await upload(httpUrl(app.driver.server!), '/anything', first.promise)
    expect(JSON.parse(sent.body)).toEqual({ text: 'first-second' })
    expect(didRead).toBe(false)
  })

  test('cancelling the request stream still lets the plugin answer 502 (node)', async () => {
    const app = makeApp(adapters.node).use(Plugin.create({ name: 'proxy' }).on('onRequest', async ({ request, response }) => {
      if (request.getPathname() !== '/proxy') return
      const reader = request.getBodyStream()!.getReader()
      await reader.read()
      await reader.cancel(new Error('upstream failed'))
      return response.status(502).send('bad gateway')
    })).controller(new Method({ path: '/ok' }).handler(({ response }) => response.success({ ok: true })))
    await app.listen({ port: 0, host: '127.0.0.1' })
    const url = httpUrl(app.driver.server!)

    const sent = await fetch(`${url}/proxy`, { method: 'POST', body: 'x'.repeat(1 << 20) })
    expect(sent.status).toBe(502)
    expect(await sent.text()).toBe('bad gateway')
    expect((await fetch(`${url}/ok`)).status).toBe(200)
  })
})

describe('adapter lifecycle details', () => {
  test('express: the user callback runs on success and receives the listen error', async () => {
    const calls: Array<Error | undefined> = []
    const app = makeApp(adapters.express)
    await Reflect.apply(app.listen, app, [express(), 0, '127.0.0.1', (err?: Error) => calls.push(err)])
    expect(calls).toEqual([undefined])
    const port = ((app.driver.server as HttpServer).address() as AddressInfo).port

    const busy = makeApp(adapters.express)
    const failures: Array<Error | undefined> = []
    await expect(Reflect.apply(busy.listen, busy, [express(), port, '127.0.0.1', (err?: Error) => failures.push(err)])).rejects.toThrow()
    expect(failures[0]).toBeInstanceOf(Error)
    expect(busy.driver.server).toBeUndefined()
  })

  test('adapter-level guards reject a second listen() on a standalone driver', async () => {
    const node = Object.create(adapters.node) as Adapter<Runtime.Node>
    const errors: Array<Error | null> = []
    node.handle = { server: createServer(), stop: async () => {} }
    await expect(node.listen({ port: 0 }, (err) => errors.push(err))).rejects.toThrow('already listening')
    expect(errors[0]).toBeInstanceOf(Error)

    const bun = Object.create(adapters.bun) as Adapter<Runtime.Bun>
    bun.handle = { server: {} as Bun.Server<unknown>, stop: async () => {} }
    const bunErrors: Array<Error | null> = []
    await expect(bun.listen({ port: 0 }, (err) => bunErrors.push(err))).rejects.toThrow('already listening')
    expect(bunErrors[0]?.message).toContain('already listening')

    const fast = Object.create(adapters.fastify) as Adapter<Runtime.Fastify>
    fast.handle = { server: createServer(), stop: async () => {} }
    const fastErrors: Array<Error | null> = []
    await expect(fast.listen(fastify(), {}, (err) => fastErrors.push(err))).rejects.toThrow('already listening')
    expect(fastErrors[0]?.message).toContain('already listening')

    const ex = Object.create(adapters.express) as Adapter<Runtime.Express>
    ex.handle = { server: createServer(), stop: async () => {} }
    await expect(Promise.resolve(ex.listen(express(), 0))).rejects.toThrow('already listening')
    const exErrors: Array<Error | undefined> = []
    await expect(Promise.resolve(ex.listen(express(), 0, (err?: Error) => exErrors.push(err)))).rejects.toThrow()
    expect(exErrors[0]).toBeInstanceOf(Error)
  })

  test('Adapter.close(): a failing stop keeps the handle so close can be retried', async () => {
    const adapter = new Adapter({ runtime: Runtime.Node, listen: () => {} })
    let attempts = 0
    const handle: ServerHandle<Runtime.Node> = {
      server: createServer(),
      async stop() {
        attempts++
        if (attempts === 1) throw new Error('stop failed')
      }
    }
    adapter.handle = handle

    const first = adapter.close()
    expect(adapter.close()).toBe(first)
    await expect(first).rejects.toThrow('stop failed')
    expect(adapter.handle).toBe(handle)
    await adapter.close()
    expect(adapter.handle).toBeUndefined()
    expect(attempts).toBe(2)
  })

  test('NodeServer.closeServer(): a server that is not listening resolves; other errors reject', async () => {
    await NodeServer.closeServer(createServer())
    const broken = { close: (done: (err?: Error) => void) => done(Object.assign(new Error('close failed'), { code: 'EOTHER' })) }
    await expect(NodeServer.closeServer(broken as unknown as HttpServer)).rejects.toThrow('close failed')
  })

  test('NodeServer.serverOptions(): only claimable, non-h2c upgrades become upgrade events', () => {
    const adapter = new Adapter({ runtime: Runtime.Node, listen: () => {} })
    const shouldUpgrade = (NodeServer.serverOptions(adapter) as { shouldUpgradeCallback(request: IncomingMessage): boolean }).shouldUpgradeCallback
    const req = (upgrade?: string) => ({ headers: { upgrade } }) as unknown as IncomingMessage

    expect(shouldUpgrade(req('websocket'))).toBe(false)
    adapter.onUpgrade(() => true)
    expect(shouldUpgrade(req('websocket'))).toBe(true)
    expect(shouldUpgrade(req('h2c'))).toBe(false)
    expect(shouldUpgrade(req(' H2C '))).toBe(false)
    expect(NodeServer.isH2c(req())).toBe(false)
  })

  test('NodeServer.refuse() destroys a socket that can no longer be written', () => {
    let destroyed = false
    NodeServer.refuse({ writable: false, destroy: () => { destroyed = true } } as never)
    expect(destroyed).toBe(true)
  })

  test('AdapterErrors helpers', () => {
    const error = AdapterErrors.toError('plain')
    expect(error).toBeInstanceOf(Error)
    expect(error.cause).toBe('plain')
    const original = new Error('kept')
    expect(AdapterErrors.toError(original)).toBe(original)

    class Tagged extends AsterResponse {}
    expect(AdapterErrors.missingHandler(Tagged as typeof AsterResponse)).toBeInstanceOf(Tagged)
    expect(AdapterErrors.bare().status).toBe(500)
  })
})

describe.each(targets.filter(({ name }) => name === 'bun' || name === 'fastify'))('bare 500 on $name', (target) => {
  test('a response class whose transport always throws ends as an empty 500', async () => {
    const logger = new MemoryLogger()
    const app = makeApp(target.driver, logger)
      .use(Plugin.create({ name: 'broken-transport' }).mixin(
        Mixin.into(AsterResponse).overwrite('toResponse', function () { throw new Error('transport broken') })
      ))
      .controller(new Method({ path: '/ok' }).handler(({ response }) => response.success({ ok: true })))
    const url = await target.listen(app as unknown as LooseApp)

    const sent = await fetch(`${url}/ok`)
    expect(sent.status).toBe(500)
    expect(await sent.text()).toBe('')
    expect(logger.lines).toContain('error:Failed to send the error response')
  })
})

describe('bun upgrade without a websocket handler', () => {
  test('a handler that claims the upgrade falls back to routing with an error log', async () => {
    const logger = new MemoryLogger()
    const app = makeApp(adapters.bun, logger)
      .controller(new Method({ path: '/socket' }).handler(({ response }) => response.status(426).send('Upgrade Required')))
    app.driver.onUpgrade(() => true)
    const url = await targets[3]!.listen(app as unknown as LooseApp)
    const { port } = new URL(url)

    const raw = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(port), '127.0.0.1', () => {
        socket.write('GET /socket HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: test-protocol\r\n\r\n')
      })
      let data = ''
      socket.on('data', (chunk) => {
        data += chunk.toString()
        if (data.includes('Upgrade Required', data.indexOf('\r\n\r\n'))) {
          socket.destroy()
          resolve(data)
        }
      })
      socket.on('error', reject)
    })
    expect(raw).toStartWith('HTTP/1.1 426')
    expect(logger.lines.some((line) => line.includes('no Bun websocket handler is registered'))).toBe(true)
  })
})

describe.each(targets)('streamed response failures on $name', (target) => {
  test('a client abort runs the generator cleanup', async () => {
    const finished = signal()
    async function* infinite() {
      try {
        // No timer: each adapter's pull/backpressure sets the pace.
        for (;;) yield 'x'.repeat(1024)
      } finally {
        finished.resolve()
      }
    }
    const app = makeApp(target.driver)
      .controller(new Method({ path: '/infinite' }).handler(({ response }) => response.stream(infinite(), { contentType: 'text/plain' })))
    const url = await target.listen(app as unknown as LooseApp)

    const controller = new AbortController()
    const sent = await fetch(`${url}/infinite`, { signal: controller.signal })
    const reader = sent.body!.getReader()
    await reader.read()
    controller.abort()
    // No timer race: if the cleanup leaks, the test's own timeout fails.
    await finished.promise
  })

  test('a source that fails mid-stream truncates the body and logs once', async () => {
    const logger = new MemoryLogger()
    const gate = signal()
    async function* failing() {
      yield 'partial'
      await gate.promise
      throw new Error('mid-stream')
    }
    const app = makeApp(target.driver, logger)
      .controller(new Method({ path: '/failing' }).handler(({ response }) => response.stream(failing(), { contentType: 'text/plain' })))
    const url = await target.listen(app as unknown as LooseApp)

    const sent = await fetch(`${url}/failing`)
    expect(sent.status).toBe(200)
    const reader = sent.body!.getReader()
    expect(decoder.decode((await reader.read()).value)).toBe('partial')
    gate.resolve()
    // The client never sees a clean end: the read rejects (connection aborted).
    await expect(reader.read()).rejects.toThrow()
    await logger.waitFor('error:Failed to stream the response body')
    expect(logger.lines.filter((line) => line === 'error:Failed to stream the response body')).toHaveLength(1)
  })
})
