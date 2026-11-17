import { afterEach, describe, expect, test } from 'bun:test'
import { EventEmitter } from 'events'
import { createServer, type IncomingMessage, type Server } from 'http'
import type { AddressInfo } from 'net'
import { AsterFlow, Logger, ValidationIssues, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { ClassRegistry, Mixin, Plugin, PluginConfigError } from '../packages/plugin/src/index'
import { BodyLimit, DisconnectSignal, BodyTooLargeError, createBunRequest, createExpressRequest, createFastifyRequest, createNodeRequest, Request } from '../packages/request/src/index'
import { HeaderMap } from '../packages/request/src/utils/headers'
import { AsterResponse, CookieError, CookieSerializer, HeaderLine } from '../packages/response/src/index'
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

const servers: Server[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

/** Servidor Node que entrega o `IncomingMessage` e envia `raw` headers à mão. */
async function capture(rawRequest: string): Promise<IncomingMessage> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      resolve(req)
      req.resume()
      req.on('end', () => res.end())
    })
    servers.push(server)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      void Bun.connect({ hostname: '127.0.0.1', port, socket: { open: (socket) => { socket.write(rawRequest) }, data() {} } })
    })
  })
}

describe('item 1: response.locals and HeaderLine handles', () => {
  test('locals is per response', () => {
    const a = new AsterResponse()
    const b = new AsterResponse()
    ;(a.locals as Record<string, unknown>).x = 1
    expect(b.locals).toEqual({})
  })

  test('addHeaderLine returns a handle that replaces and removes only its line', () => {
    const response = new AsterResponse()
    const first = response.addHeaderLine('Set-Cookie', 'a=1')
    const second = response.addHeaderLine('Set-Cookie', 'a=1')
    expect(first).toBeInstanceOf(HeaderLine)
    expect(first.name).toBe('Set-Cookie')
    expect(first.entry).toEqual(['Set-Cookie', 'a=1'])
    expect(response.replaceHeaderLine(second, 'a=2')).toBe(true)
    expect(second.value).toBe('a=2')
    expect(response.getHeaderLines('set-cookie')).toEqual(['a=1', 'a=2'])
    expect(response.removeHeaderLine(first)).toBe(true)
    expect(first.active).toBe(false)
    expect(response.removeHeaderLine(first)).toBe(false)
    expect(first.replace('x')).toBe(false)
    expect(response.getOutgoing().headers.getSetCookie()).toEqual(['a=2'])
    response.removeHeader('set-cookie')
    expect(second.active).toBe(false)
    expect(second.remove()).toBe(false)
  })

  test('framing headers are rejected', () => {
    expect(() => new AsterResponse().addHeaderLine('Content-Length', '1')).toThrow(TypeError)
  })
})

describe('item 7: setCookie with options', () => {
  test('serializes attributes and replaces by (name, domain, path)', () => {
    const response = new AsterResponse()
    response.setCookie('sid', 'a', { path: '/', httpOnly: true })
    response.setCookie('sid', 'b', { path: '/', httpOnly: true })
    response.setCookie('sid', 'c', { path: '/admin', domain: 'Example.com', secure: true, sameSite: 'None', maxAge: 60, expires: new Date(0), partitioned: true, priority: 'High' })
    expect(response.getHeaderLines('set-cookie')).toEqual([
      'sid=b; Path=/; HttpOnly',
      'sid=c; Domain=Example.com; Path=/admin; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; SameSite=None; Partitioned; Priority=High'
    ])
    // A linha removida por fora volta a ser criada.
    response.removeHeader('Set-Cookie')
    response.setCookie('sid', 'd', { path: '/' })
    expect(response.getHeaderLines('set-cookie')).toEqual(['sid=d; Path=/'])
    // Sem options: comportamento antigo.
    expect(new AsterResponse().setCookie('a', '1').context.cookies).toEqual({ a: '1' })
  })

  test('validation', () => {
    const bad: Array<[string, string, Parameters<typeof CookieSerializer.serialize>[2]]> = [
      ['a b', 'x', {}],
      ['a', 'x;y', {}],
      ['a', 'x', { path: '/;x' }],
      ['a', 'x', { maxAge: 1.5 }],
      ['a', 'x', { expires: new Date('nope') }],
      ['a', 'x', { sameSite: 'None' }],
      ['a', 'x', { partitioned: true }],
      ['__Secure-a', 'x', {}],
      ['__Host-a', 'x', { secure: true, path: '/a' }],
      ['__Host-a', 'x', { secure: true, path: '/', domain: 'a.test' }]
    ]
    for (const [name, value, options] of bad) expect(() => CookieSerializer.serialize(name, value, options)).toThrow(CookieError)
    expect(CookieSerializer.serialize('__Host-a', '"q"', { secure: true, path: '/', sameSite: 'Lax' })).toBe('__Host-a="q"; Path=/; Secure; SameSite=Lax')
    expect(CookieSerializer.serialize('__Secure-a', 'x', { secure: true })).toBe('__Secure-a=x; Secure')
    expect(CookieSerializer.key('a')).toBe('a||')
    expect(new CookieError('m').name).toBe('CookieError')
  })
})

describe('item 5: duplicate request headers', () => {
  test('Node keeps duplicate lines; getHeaders still joins them', async () => {
    const message = await capture('GET /x HTTP/1.1\r\nHost: a\r\nCookie: a=1\r\nCookie: b=2, c\r\nX-A: 1\r\n\r\n')
    const request = createNodeRequest(message)
    expect(request.getHeaderAll('Cookie')).toEqual(['a=1', 'b=2, c'])
    expect(request.getRawHeaders()).toContainEqual(['x-a', '1'])
    expect(request.getHeaderAll('missing')).toEqual([])
    expect(createExpressRequest(message as never).getHeaderAll('cookie')).toHaveLength(2)
    expect(createFastifyRequest({ raw: message, headers: message.headers, url: '/x', method: 'GET' } as never).getHeaderAll('cookie')).toHaveLength(2)
  })

  test('structural requests without rawHeaders fall back to getHeaders()', () => {
    const request = createFastifyRequest({ headers: { 'x-a': '1' }, url: '/', method: 'GET' } as never)
    expect(request.getRawHeaders()).toEqual([['x-a', '1']])
    expect(request.getHeaderAll('X-A')).toEqual(['1'])
  })

  test('Bun/Fetch merged Cookie is re-split heuristically', () => {
    const headers = new Headers()
    headers.append('cookie', 'a=1')
    headers.append('cookie', 'b=2')
    headers.append('x-b', '1')
    headers.append('x-b', '2')
    const request = createBunRequest(new globalThis.Request('http://x/', { headers }))
    // Bun 1.4 já junta `Cookie` com '; ' (correto); a Fetch padrão junta com ', '.
    expect(request.getHeaderAll('cookie').join('; ')).toBe('a=1; b=2')
    expect(HeaderMap.splitMergedCookie('a=1, b=2, c, d=4')).toEqual(['a=1', 'b=2, c', 'd=4'])
    expect(request.getHeaderAll('x-b')).toEqual(['1, 2'])
    expect(HeaderMap.pairs(['A', '1', 'b'])).toEqual([['a', '1']])
  })
})

describe('item 6: per-call body limit', () => {
  test('BodyLimit.with lowers the limit only during fn', () => {
    const target = { maxBodyBytes: 10 as number | undefined }
    expect(BodyLimit.with(target, 5, () => target.maxBodyBytes)).toBe(5)
    expect(BodyLimit.with(target, 50, () => target.maxBodyBytes)).toBe(10)
    expect(target.maxBodyBytes).toBe(10)
    target.maxBodyBytes = undefined
    expect(BodyLimit.with(target, 3, () => target.maxBodyBytes)).toBe(3)
    expect(target.maxBodyBytes).toBeUndefined()
  })

  test('declared Content-Length over maxBytes fails without reading or memoizing', async () => {
    const request = createBunRequest(new globalThis.Request('http://x/', { method: 'POST', body: '{"a":1}', headers: { 'content-length': '7' } }))
    await expect(request.getBody({ maxBytes: 3 }) as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
    expect(request.bodyState).toBe('unread')
    expect(await request.getBody()).toEqual({ a: 1 })
    // Já lido: só o Content-Length é conferido.
    expect(await request.getBody({ maxBytes: 100 })).toEqual({ a: 1 })
    await expect(request.getBody({ maxBytes: 3 }) as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
  })

  test('a chunked body over maxBytes is not memoized in the AsterRequest', async () => {
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('{"a":12345}')); c.close() } })
    const request = createBunRequest(new globalThis.Request('http://x/', { method: 'POST', body, duplex: 'half' } as RequestInit))
    request.maxBodyBytes = 1000
    const failed = request.getBody({ maxBytes: 4 }) as Promise<unknown>
    expect(request.maxBodyBytes).toBe(1000)
    await expect(failed).rejects.toBeInstanceOf(BodyTooLargeError)
    // A leitura compartilhada usou o limite global: só a chamada com `maxBytes` falha.
    expect(await request.getBody()).toEqual({ a: 12345 })
  })

  test('other failures stay memoized; maxBytes >= maxBodyBytes uses the normal path; sync bases', async () => {
    const boom = new Error('boom')
    let calls = 0
    const request = new Request({} as never, { getBody: () => { calls++; return Promise.reject(boom) }, getHeaders: () => ({}), getMethod: () => 'POST', getPathname: () => '/' })
    request.maxBodyBytes = 10
    await expect(request.getBody({ maxBytes: 5 }) as Promise<unknown>).rejects.toBe(boom)
    await expect(request.getBody({ maxBytes: 50 }) as Promise<unknown>).rejects.toBe(boom)
    expect(calls).toBe(1)
    const sync = new Request({} as never, { getBody: () => 'v', getHeaders: () => ({}), getMethod: () => 'POST', getPathname: () => '/' })
    expect(sync.getBody({ maxBytes: 5 })).toBe('v')
  })

  test('Fastify (real raw) checks the declared Content-Length of an already-parsed body', async () => {
    const message = await capture('POST /x HTTP/1.1\r\nHost: a\r\nContent-Type: application/json\r\nContent-Length: 9\r\n\r\n{"a":123}')
    const request = createFastifyRequest({ raw: message, body: { a: 123 }, headers: message.headers, url: '/x', method: 'POST' } as never)
    request.maxBodyBytes = 5
    await expect(request.getBody() as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
  })
})

describe('item 8: ValidationIssues', () => {
  test('parses JSON, falls back to message, and handles undefined', () => {
    expect(ValidationIssues.from('[{"path":["a"]}]')).toEqual([{ path: ['a'] }])
    expect(ValidationIssues.from('nope')).toEqual({ message: 'nope' })
    expect(ValidationIssues.from(undefined)).toEqual({})
  })
})

describe('items 2-4: plugins', () => {
  test('flatten collisions warn with both names; flatten(false) opts out', async () => {
    const logger = new MemoryLogger()
    const a = Plugin.create({ name: 'a' }).config({ secret: 'a', onlyA: 1 })
    const b = Plugin.create({ name: 'b' }).config({ secret: 'b' })
    const c = Plugin.create({ name: 'c', flatten: false }).config({ secret: 'c' })
    const d = Plugin.create({ name: 'd' }).config({ secret: 'd' }).flatten(false)
    expect(c.flattened).toBe(false)
    expect(d.flattened).toBe(false)
    let seen: unknown
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger })
      .use(a).use(b).use(c).use(d)
      .controller(new Method({ path: '/p', methods: ['get'] }).handler(({ response, plugins }) => {
        seen = plugins
        return response.success('ok')
      }))
    await app.listen({ port: 0, hostname: '127.0.0.1' } as never)
    try {
      await app.driver.dispatch(createBunRequest(new globalThis.Request('http://x/p'), app.classes.get(Request)) as never, (r) => r)
    } finally {
      await app.close({ force: true })
    }
    const warns = logger.lines.filter((line) => line.startsWith('warn:Plugin context key collision'))
    expect(warns).toHaveLength(1)
    expect(warns[0]).toContain('"Plugins":"a, b"')
    expect(seen).toEqual({ secret: 'b', onlyA: 1 })
    expect(app.plugin(c)).toEqual({ secret: 'c' })
  })

  test('plugin(instance) and plugin(name) return the context', () => {
    const p = Plugin.create({ name: 'typed' }).config({ n: 1 })
    const app = new AsterFlow({ logger: new MemoryLogger() }).use(p)
    expect(app.plugin({ name: 'typed', context: { n: 0 } })).toEqual({ n: 1 })
    expect(app.plugin('typed')).toEqual({ n: 1 })
  })

  test('optionalDependency requires keys only when the dependency is absent', async () => {
    const cookie = Plugin.create({ name: 'cookie' })
    const session = Plugin.create({ name: 'session' }).config<{ secrets?: string[] }>({}).optionalDependency(cookie, { requiresWhenAbsent: ['secrets'] })
    expect(session.dependencies).toEqual([{ plugin: 'cookie', requiresWhenAbsent: ['secrets'] }])
    const lonely = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new MemoryLogger() }).use(session)
    await expect(lonely.listen({ port: 0 } as never)).rejects.toBeInstanceOf(PluginConfigError)
    expect(() => PluginConfigError.check([{ name: 's', context: { secrets: ['x'] }, dependencies: [{ plugin: 'cookie', requiresWhenAbsent: ['secrets'] }] }])).not.toThrow()
    expect(() => PluginConfigError.check([{ name: 's', context: {} }])).not.toThrow()
    const both = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new MemoryLogger() }).use(cookie).use(session.optionalDependency('other', { requiresWhenAbsent: [] }))
    await both.listen({ port: 0, hostname: '127.0.0.1' } as never)
    await both.close({ force: true })
  })

  test('Mixin.context reads the owning plugin context of the compiled class app', async () => {
    let fromMixin: unknown
    const owner = Plugin.create({ name: 'owner' }).config({ greeting: 'hi' }).derive('loud', (ctx) => ctx.greeting.toUpperCase())
    owner.mixin(Mixin.into(AsterResponse).inject('success', 'before', function () {
      fromMixin = Mixin.context(this, owner)
    }))
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new MemoryLogger() }).use(owner)
      .controller(new Method({ path: '/m', methods: ['get'] }).handler(({ response }) => response.success('ok')))
    await app.listen({ port: 0, hostname: '127.0.0.1' } as never)
    try {
      await app.driver.dispatch(createBunRequest(new globalThis.Request('http://x/m'), app.classes.get(Request)) as never, (r) => r)
    } finally {
      await app.close({ force: true })
    }
    expect(fromMixin).toEqual({ greeting: 'hi', loud: 'HI' })
    expect(Mixin.context(new AsterResponse(), 'owner')).toBeUndefined()
    const registry = new ClassRegistry()
    expect(registry.context('x')).toBeUndefined()
  })
})

describe('item 10: DisconnectSignal abort listeners', () => {
  const output = () => Object.assign(new EventEmitter(), { writableFinished: false, destroyed: false })
  test('output close aborts; a finished response does not', () => {
    const open = output()
    const signal = DisconnectSignal.from(open as never)
    open.emit('close')
    expect(signal.aborted).toBe(true)
    const done = Object.assign(output(), { writableFinished: true })
    const quiet = DisconnectSignal.from(done as never)
    done.emit('close')
    expect(quiet.aborted).toBe(false)
  })
  test('input close aborts only when the upload is incomplete', () => {
    const complete = Object.assign(new EventEmitter(), { complete: true })
    const a = DisconnectSignal.from(output() as never, complete as never)
    complete.emit('close')
    expect(a.aborted).toBe(false)
    const cut = Object.assign(new EventEmitter(), { complete: false })
    const b = DisconnectSignal.from(output() as never, cut as never)
    cut.emit('close')
    expect(b.aborted).toBe(true)
  })
  test('an already-destroyed output aborts at once', () => {
    expect(DisconnectSignal.from(Object.assign(output(), { destroyed: true }) as never).aborted).toBe(true)
  })
})

describe('item 10: eager param parse', () => {
  test('a bad typed param answers 400, not 500', async () => {
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new MemoryLogger() })
      .controller(new Method({ path: '/n/:id.number', methods: ['get'] }).handler(({ response }) => response.success('ok')))
    const response = await app.driver.dispatch(createBunRequest(new globalThis.Request('http://x/n/abc'), app.classes.get(Request)) as never, (r) => r) as AsterResponse
    expect(response.getStatus()).toBe(400)
  })
})
