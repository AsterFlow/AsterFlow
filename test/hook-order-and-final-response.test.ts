import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import { request as httpRequest, type IncomingHttpHeaders, type Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { z } from 'zod'
import { AsterFlow, Logger, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { Adapter } from '../packages/adapter/src/controllers/Adapter'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { Plugin } from '../packages/plugin/src/controllers/Plugin'
import { AsterRequest } from '../packages/request/src/controllers/Request'
import { BodyTooLargeError } from '../packages/request/src/controllers/BodyReadError'
import { BodyLimit } from '../packages/request/src/utils/BodyLimit'
import { createBunRequest } from '../packages/request/src/adapters/bun'
import { createNodeRequest } from '../packages/request/src/adapters/node'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { ResponseStreamError } from '../packages/response/src/controllers/ResponseStream'
import { Method, RouteInspector } from '../packages/router/src/index'
import { IncomingMessage } from 'http'
import { Socket } from 'net'

/** Waits (via loop events, no fixed deadline) until `check()` holds; fails after 2s. */
async function until(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('until(): condition not met')
    await new Promise((resolve) => setImmediate(resolve))
  }
}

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
}

type App = {
  listen: (...args: never[]) => Promise<void>
  close(): Promise<void>
  driver: AnyAdapter
}

const apps: App[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close()
})

const httpUrl = (server: HttpServer) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const runtimes = {
  node: {
    driver: adapters.node,
    async listen(app: App) {
      await Reflect.apply(app.listen, app, [{ port: 0, host: '127.0.0.1' }])
      return httpUrl(app.driver.server as HttpServer)
    }
  },
  express: {
    driver: adapters.express,
    async listen(app: App) {
      await Reflect.apply(app.listen, app, [express(), 0, '127.0.0.1'])
      return httpUrl(app.driver.server as HttpServer)
    }
  },
  fastify: {
    driver: adapters.fastify,
    async listen(app: App) {
      await Reflect.apply(app.listen, app, [fastify(), { port: 0, host: '127.0.0.1' }, () => {}])
      return httpUrl(app.driver.server as HttpServer)
    }
  },
  bun: {
    driver: adapters.bun,
    async listen(app: App) {
      await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
      return (app.driver.server as unknown as Bun.Server<unknown>).url.origin
    }
  }
} as const

function makeApp(driver: AnyAdapter, options: { logger?: Logger, maxBodyBytes?: number } = {}) {
  return new AsterFlow({ driver, logger: options.logger ?? new MemoryLogger(), maxBodyBytes: options.maxBodyBytes })
}

async function start(app: unknown, runtime: keyof typeof runtimes = 'node'): Promise<string> {
  apps.push(app as App)
  return runtimes[runtime].listen(app as App)
}

/** Raw HTTP request (Node): status, headers and body; `chunks` without Content-Length becomes chunked. */
function raw(url: string, options: { method?: string, headers?: Record<string, string>, chunks?: string[] } = {}) {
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

describe.each(Object.keys(runtimes) as Array<keyof typeof runtimes>)('HEAD routing on %s', (runtime) => {
  test('HEAD falls back to GET, explicit HEAD wins, no GET is 404', async () => {
    const seen: Array<string | undefined> = []
    const app = makeApp(runtimes[runtime].driver)
      .use(Plugin.create({ name: 'spy' }).on('onSend', ({ router }) => { seen.push(router?.path) }))
      .controller(new Method({ path: '/item' }).handler(({ response }) => response.setHeader('X-Item', '1').success({ ok: true })))
      .controller(new Method({ path: '/explicit' }).handler(({ response }) => response.success('get')))
      .controller(new Method({ path: '/explicit', methods: ['head'] }).handler(({ response }) => response.setHeader('X-Head', 'yes').success('')))
      .controller(new Method({ path: '/only-post', methods: ['post'] }).handler(({ response }) => response.success('post')))
    const url = await start(app, runtime)

    const head = await fetch(`${url}/item`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('x-item')).toBe('1')
    expect(head.headers.get('content-type')).toContain('application/json')
    expect(await head.text()).toBe('')

    if (runtime === 'node') {
      // The GET's Content-Length (11 bytes of `{"ok":true}`), no body.
      const headRaw = await raw(`${url}/item`, { method: 'HEAD' })
      expect(headRaw.headers['content-length']).toBe('11')
      expect(headRaw.body).toBe('')
    }

    const explicit = await fetch(`${url}/explicit`, { method: 'HEAD' })
    expect(explicit.headers.get('x-head')).toBe('yes')

    expect((await fetch(`${url}/only-post`, { method: 'HEAD' })).status).toBe(404)
    expect(seen[0]).toBe('/item')
    expect(seen).toContain('/explicit')
  })
})

describe('routes.find and all-method routes', () => {
  test('specific verb wins over all; all matches any verb', async () => {
    const app = makeApp(adapters.node)
      .controller(new Method({ path: '/any', methods: ['all'] }).handler(({ request, response }) => response.success(`all:${request.getMethod()}`)))
      .controller(new Method({ path: '/mixed' }).handler(({ response }) => response.success('get')))
      .controller(new Method({ path: '/mixed', methods: ['all'] }).handler(({ response }) => response.success('all')))

    expect(app.routes.find('get', '/mixed')?.methods).toEqual(['get'])
    expect(app.routes.find('POST', '/mixed')?.methods).toEqual(['all'])
    expect(app.routes.find('HEAD', '/mixed')?.methods).toEqual(['get'])
    expect(app.routes.find('all', '/nothing')).toBeUndefined()
    expect(app.routes.find('DELETE', '/nothing')).toBeUndefined()

    const url = await start(app)
    expect(await (await fetch(`${url}/any`, { method: 'PATCH' })).text()).toBe('all:PATCH')
    expect(await (await fetch(`${url}/mixed`, { method: 'PUT' })).text()).toBe('all')
    expect(await (await fetch(`${url}/mixed`)).text()).toBe('get')
  })
})

describe('hook ordering', () => {
  test('order and priority across plugins; default keeps registration order', async () => {
    const calls: string[] = []
    const record = (label: string) => () => { calls.push(label) }
    const a = Plugin.create({ name: 'a' })
      .on('onRequest', record('a:req'))
      .on('onSend', record('a:send'))
      .on('beforeInitialize', record('a:init'))
    const b = Plugin.create({ name: 'b' })
      .on('onRequest', record('b:req:last'), { order: 'last' })
      .on('onRequest', record('b:req:hi'), { priority: 10 })
      .on('onSend', record('b:send'))
      .on('onResponse', record('b:res'))
    const c = Plugin.create({ name: 'c' })
      .on('onRequest', record('c:req:first'), { order: 'first' })
      .on('onSend', record('c:send:first'), { order: 'first', priority: -1 })
      .on('onSend', record('c:send:first2'), { order: 'first', priority: 5 })
      .on('beforeInitialize', record('c:init:first'), { order: 'first' })
      .on('onFinal', record('c:final'))
    const app = makeApp(adapters.node).use(a).use(b)
      .controller(new Method({ path: '/x' }).handler(({ response }) => response.success('x')))
    // `use()` after a `collectHooks` (via listen) invalidates the cache.
    app.use(c)
    const url = await start(app)
    await (await fetch(`${url}/x`)).text()
    await until(() => calls.includes('c:final'))

    expect(calls).toEqual([
      'c:init:first', 'a:init',
      'c:req:first', 'b:req:hi', 'a:req', 'b:req:last',
      'b:res',
      'c:send:first2', 'c:send:first', 'a:send', 'b:send',
      'c:final'
    ])
  })

  test('requires() keeps the plugin and makes the key part of the context', () => {
    const plugin = Plugin.create({ name: 'req' }).config({ ttl: 1 }).requires<{ secret: string }>()
    expect(plugin.build({ config: { secret: 's' }, logger: new Logger() }).context).toEqual({ ttl: 1, secret: 's' })
  })
})

describe('final-response guarantee', () => {
  test('final onSend runs after replacements and on the 500; onFinal sees what was sent', async () => {
    const logger = new MemoryLogger()
    const finals: Array<{ status: number, cors?: string }> = []
    const plugin = Plugin.create({ name: 'final' })
      .on('onSend', ({ response }) => { response.setHeader('X-Cors', 'yes') }, { final: true })
      .on('onSend', ({ request }) => {
        if (request.getPathname() === '/boom') throw new Error('hook boom')
        if (request.getPathname() === '/swap') return new AsterResponse().status(202).send('swapped')
      })
      .on('onSend', ({ request }) => {
        if (request.getPathname() === '/final-boom') throw new Error('final boom')
      }, { final: true, order: 'last' })
      .on('onFinal', ({ response }) => { finals.push({ status: Number(response.getStatus()), cors: response.getHeader('X-Cors') }) })
      .on('onFinal', () => { throw new Error('onFinal boom') })
    const app = makeApp(adapters.node, { logger }).use(plugin)
      .controller(new Method({ path: '/swap' }).handler(({ response }) => response.success('a')))
      .controller(new Method({ path: '/boom' }).handler(({ response }) => response.success('a')))
      .controller(new Method({ path: '/final-boom' }).handler(({ response }) => response.success('a')))
    const url = await start(app)

    const swap = await fetch(`${url}/swap`)
    expect(swap.status).toBe(202)
    expect(swap.headers.get('x-cors')).toBe('yes')
    const boom = await fetch(`${url}/boom`)
    expect(boom.status).toBe(500)
    expect(boom.headers.get('x-cors')).toBe('yes')
    const finalBoom = await fetch(`${url}/final-boom`)
    expect(finalBoom.status).toBe(500)
    await Promise.all([swap.text(), boom.text(), finalBoom.text()])
    await until(() => finals.length === 3 && logger.lines.filter((line) => line.includes('onFinal hook failed')).length === 3)

    expect(finals).toEqual([{ status: 202, cors: 'yes' }, { status: 500, cors: 'yes' }, { status: 500, cors: undefined }])
    expect(logger.lines.filter((line) => line.includes('onFinal hook failed'))).toHaveLength(3)
  })

  test('dispatch calls onFinal once with the fallback 500, the stream error, and logs its failure', async () => {
    const make = () => {
      const driver = Object.create(adapters.node) as Adapter<never>
      driver.logger = new MemoryLogger()
      const finals: Array<{ status: number, error: unknown }> = []
      driver.onFinal = (_request, response, error) => { finals.push({ status: Number(response.getStatus()), error }) }
      return { driver, finals }
    }
    const request = new AsterRequest(new IncomingMessage(new Socket()), { getBody: () => ({}), getHeaders: () => ({}), getMethod: () => 'GET', getPathname: () => '/' }) as never

    const failing = make()
    failing.driver.onRequest = () => { throw new Error('handler') }
    expect(await failing.driver.dispatch(request, (response) => response.getStatus())).toBe(500)
    expect(failing.finals).toEqual([{ status: 500, error: undefined }])

    const streaming = make()
    streaming.driver.onRequest = () => new AsterResponse().success('ok')
    const streamErr = new ResponseStreamError('abort', { cause: new Error('abort'), aborted: true })
    expect(await streaming.driver.dispatch(request, () => { throw streamErr })).toBeUndefined()
    expect(streaming.finals).toEqual([{ status: 200, error: streamErr }])

    const fatal = make()
    fatal.driver.onRequest = () => new AsterResponse().success('ok')
    const sendErr = new Error('send')
    expect(await fatal.driver.dispatch(request, () => { throw sendErr })).toBeUndefined()
    expect(fatal.finals).toEqual([{ status: 500, error: sendErr }])

    const throwing = make()
    throwing.driver.onRequest = () => new AsterResponse().success('ok')
    throwing.driver.onFinal = () => { throw new Error('final') }
    expect(await throwing.driver.dispatch(request, (response) => response.getStatus())).toBe(200)
    expect((throwing.driver.logger as MemoryLogger).lines).toContain('error:onFinal failed')

    const bare = Object.create(adapters.node) as Adapter<never>
    bare.logger = undefined
    bare.onRequest = () => new AsterResponse().success('ok')
    bare.onFinal = () => { throw new Error('final') }
    const original = console.error
    const printed: unknown[] = []
    console.error = (...args: unknown[]) => { printed.push(args[0]) }
    try {
      expect(await bare.dispatch(request, (response) => response.getStatus())).toBe(200)
    } finally {
      console.error = original
    }
    expect(printed).toEqual(['onFinal failed:'])
  })
})

describe('plugin contexts and locals', () => {
  test('app.plugin() resolves each plugin context without collisions; locals are per request', async () => {
    const jwt = Plugin.create({ name: 'jwt' }).config({ secret: 'jwt-secret' })
    const auth = Plugin.create({ name: 'auth' }).config({ secret: 'auth-secret' })
      .on('onRequest', ({ instance, request }) => {
        Object.assign(request.locals, { jwtSecret: instance.plugin('jwt')?.secret })
      })
    const app = makeApp(adapters.node).use(jwt).use(auth)
      .controller(new Method({ path: '/ctx' }).handler(({ request, response, plugins }) =>
        response.success({ locals: request.locals, flat: plugins.secret })))
    expect(app.plugin(jwt)?.secret).toBe('jwt-secret')
    expect(app.plugin(auth)?.secret).toBe('auth-secret')
    expect(app.plugin('missing')).toBeUndefined()
    const url = await start(app)

    const [one, two] = await Promise.all([fetch(`${url}/ctx`), fetch(`${url}/ctx`)])
    expect(await one.json()).toEqual({ locals: { jwtSecret: 'jwt-secret' }, flat: 'auth-secret' })
    expect(await two.json()).toEqual({ locals: { jwtSecret: 'jwt-secret' }, flat: 'auth-secret' })
  })

  test('flattened key collision: equal values do not warn, different values do', async () => {
    const collisions = (logger: MemoryLogger) => logger.lines.filter((line) => line.includes('Plugin context key collision'))

    const sameLogger = new MemoryLogger()
    const sameA = Plugin.create({ name: 'same-a' }).config({ shared: 'v1' })
    const sameB = Plugin.create({ name: 'same-b' }).config({ shared: 'v1' })
    await start(makeApp(adapters.node, { logger: sameLogger }).use(sameA).use(sameB))
    expect(collisions(sameLogger)).toEqual([])

    const diffLogger = new MemoryLogger()
    const diffA = Plugin.create({ name: 'diff-a' }).config({ shared: 'v1' })
    const diffB = Plugin.create({ name: 'diff-b' }).config({ shared: 'v2' })
    const app = makeApp(adapters.node, { logger: diffLogger }).use(diffA).use(diffB)
    await start(app)
    expect(collisions(diffLogger)).toHaveLength(1)
    expect(collisions(diffLogger)[0]).toStartWith('warn:')
  })
})

describe('maxBodyBytes', () => {
  const schemaRoute = () => new Method({ path: '/echo', methods: ['post'] })
    .schema(z.object({ a: z.string() }))
    .handler(({ response, schema }) => response.success(schema))

  test.each(['node', 'bun'] as const)('%s: 413 for declared and chunked bodies, at-limit is allowed', async (runtime) => {
    const app = makeApp(runtimes[runtime].driver, { maxBodyBytes: 16 }).controller(schemaRoute())
    const url = await start(app, runtime)

    const ok = await raw(`${url}/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, chunks: ['{"a":"1234567"}'] })
    expect(ok.status).toBe(200)

    const declared = await raw(`${url}/echo`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '40' }, chunks: ['{"a":"12345678901234567890123456789012"}'] })
    expect(declared.status).toBe(413)
    expect(JSON.parse(declared.body)).toMatchObject({ code: 'PAYLOAD_TOO_LARGE', details: { limit: 16 } })

    const chunked = await raw(`${url}/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, chunks: ['{"a":"1234', '5678901234567890"}'] })
    expect(chunked.status).toBe(413)
  })

  test('getBodyStream is limited on every adapter path (raw body route)', async () => {
    const route = RouteInspector.extend(new Method({ path: '/raw', methods: ['post'] }), { rawBody: true }).handler(async ({ request, response }) => {
      try {
        return response.success(await new Response(request.getBodyStream()).text())
      } catch (err) {
        return response.status(413).send(BodyTooLargeError.is(err) ? 'too large' : 'other')
      }
    })
    for (const runtime of ['node', 'express', 'fastify'] as const) {
      const app = makeApp(runtimes[runtime].driver, { maxBodyBytes: 8 }).controller(route)
      let url: string
      if (runtime === 'fastify') {
        // No body parser: the raw stream reaches the route intact.
        const server = fastify()
        server.removeAllContentTypeParsers()
        server.addContentTypeParser('*', (_req, _payload, done) => done(null))
        apps.push(app as unknown as App)
        await Reflect.apply(app.listen, app, [server, { port: 0, host: '127.0.0.1' }, () => {}])
        url = httpUrl(app.driver.server as HttpServer)
      } else {
        url = await start(app, runtime)
      }
      expect((await raw(`${url}/raw`, { method: 'POST', chunks: ['1234'] })).body).toBe('1234')
      expect((await raw(`${url}/raw`, { method: 'POST', chunks: ['12345', '67890'] })).body).toBe('too large')
      expect((await raw(`${url}/raw`, { method: 'POST', headers: { 'content-length': '10' }, chunks: ['1234567890'] })).body).toBe('too large')
    }
  })

  test('BodyLimit helpers and request body state', async () => {
    expect(() => BodyLimit.checkDeclared('nope', 1)).not.toThrow()
    expect(() => BodyLimit.checkDeclared(undefined, 1)).not.toThrow()
    const source = new Response('abc').body!
    expect(BodyLimit.stream(source, Infinity)).toBe(source)
    expect(await BodyLimit.bytes(new Response('abc').body!, 3)).toHaveLength(3)
    await expect(BodyLimit.bytes(new Response('abcd').body!, 3)).rejects.toBeInstanceOf(BodyTooLargeError)
    const limited = BodyLimit.stream(new Response('abc').body!, 10)
    await limited.cancel('stop')
    expect(BodyTooLargeError.is(new Error('x'))).toBe(false)

    const bun = createBunRequest(new Request('http://x/', { method: 'POST', body: 'hello' }))
    expect(bun.bodyState).toBe('unread')
    const first = bun.getBody()
    expect(bun.bodyState).toBe('reading')
    expect(bun.getBody()).toBe(first)
    expect(await first).toBe('hello')
    expect(bun.bodyState).toBe('read')

    const streamed = createBunRequest(new Request('http://x/', { method: 'POST', body: 'hello' }))
    expect(streamed.getBodyStream()).not.toBeNull()
    expect(streamed.bodyState).toBe('streamed')
    const empty = createBunRequest(new Request('http://x/'))
    empty.limits = { maxBodyBytes: 4 }
    expect(await empty.getBody()).toEqual({})
    // With a limit, the bytes read (none) are redelivered.
    expect(await new Response(empty.getBodyStream()).text()).toBe('')
    const declared = createBunRequest(new Request('http://x/', { method: 'POST', body: 'hello world', headers: { 'content-length': '11' } }))
    declared.limits = { maxBodyBytes: 4 }
    await expect(declared.getBody() as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
    const broken = createBunRequest(new Request('http://x/', {
      method: 'POST',
      body: new ReadableStream({ pull: (controller) => controller.error(new Error('source')) })
    }))
    broken.limits = { maxBodyBytes: 100 }
    // A source failure (abort/reset) does not become an empty body.
    await expect(broken.getBody() as Promise<unknown>).rejects.toMatchObject({ code: 'BODY_ABORTED', cause: { message: 'source' } })
    const used = createBunRequest(new Request('http://x/', { method: 'POST', body: 'hello' }))
    used.limits = { maxBodyBytes: 100 }
    await used.raw.text()
    expect(await used.getBody()).toEqual({})

    const sync = new AsterRequest(new IncomingMessage(new Socket()), {
      getBody: () => { throw new Error('sync') }, getHeaders: () => ({}), getMethod: () => 'GET', getPathname: () => '/'
    })
    expect(() => sync.getBody()).toThrow('sync')
    expect(sync.bodyState).toBe('unread')
    const plain = new AsterRequest(new IncomingMessage(new Socket()), { getBody: () => 'v', getHeaders: () => ({}), getMethod: () => 'GET', getPathname: () => '/' })
    expect(plain.getBody()).toBe('v')
    expect(plain.bodyState).toBe('read')

    const message = new IncomingMessage(new Socket())
    message.headers['content-length'] = '100'
    const node = createNodeRequest(message)
    node.limits = { maxBodyBytes: 10 }
    await expect(node.getBody() as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
  })
})

describe('getMethod is upper-case on every adapter', () => {
  test.each(Object.keys(runtimes) as Array<keyof typeof runtimes>)('%s', async (runtime) => {
    const app = makeApp(runtimes[runtime].driver)
      .controller(new Method({ path: '/m', methods: ['patch'] }).handler(({ request, response }) => response.success(request.getMethod())))
    const url = await start(app, runtime)
    expect(await (await fetch(`${url}/m`, { method: 'PATCH' })).text()).toBe('PATCH')
  })
})

describe('response null-body statuses', () => {
  test('notModified, 204 and 205 have no body and no default Content-Type', async () => {
    expect(new AsterResponse().notModified().getStatus()).toBe(304)
    const outgoing = new AsterResponse().status(204).send(undefined).getOutgoing()
    expect(outgoing.body).toBeNull()
    expect(outgoing.headers.get('content-type')).toBeNull()
    const custom = new AsterResponse().setHeader('Content-Type', 'text/html').status(205).send('x').getOutgoing()
    expect(custom.headers.get('content-type')).toBe('text/html')
    expect(custom.body).toBeNull()
    const stream = new AsterResponse().stream((async function * () { yield 'x' })())
    expect(stream.status(304).getOutgoing().body).not.toBeNull()
    expect(new AsterResponse().payloadTooLarge({ big: true }).getStatus()).toBe(413)

    for (const runtime of ['node', 'bun'] as const) {
      const app = makeApp(runtimes[runtime].driver)
        .controller(new Method({ path: '/etag' }).handler(({ response }) => response.setHeader('ETag', '"1"').notModified()))
        .controller(new Method({ path: '/empty' }).handler(({ response }) => response.noContent(undefined)))
      const url = await start(app, runtime)
      const notModified = await fetch(`${url}/etag`)
      expect(notModified.status).toBe(304)
      expect(notModified.headers.get('etag')).toBe('"1"')
      expect(notModified.headers.get('content-type')).toBeNull()
      const empty = await fetch(`${url}/empty`)
      expect(empty.status).toBe(204)
      expect(await empty.text()).toBe('')
    }
  })
})

describe('express adapter', () => {
  test('x-powered-by is disabled', async () => {
    const app = makeApp(adapters.express).controller(new Method({ path: '/p' }).handler(({ response }) => response.success('p')))
    const url = await start(app, 'express')
    const res = await fetch(`${url}/p`)
    expect(res.headers.get('x-powered-by')).toBeNull()
  })
})
