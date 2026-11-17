import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import { EventEmitter } from 'events'
import { mkdtempSync, writeFileSync } from 'fs'
import { open, type FileHandle } from 'fs/promises'
import type { Server as HttpServer } from 'http'
import { connect, type AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { AsterFlow, Logger, RouteMatch, type LogDetails, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { UpgradeRegistry } from '../packages/adapter/src/controllers/UpgradeRegistry'
import type { AnyAdapter, Runtime, UpgradeContext } from '../packages/adapter/src/types/adapter'
import { ClassRegistry, MixinConflictError } from '../packages/plugin/src/mixin/ClassRegistry'
import { Mixin } from '../packages/plugin/src/mixin/Mixin'
import { Plugin } from '../packages/plugin/src/controllers/Plugin'
import { AsterRequest } from '../packages/request/src/controllers/Request'
import { DisconnectSignal } from '../packages/request/src/utils/DisconnectSignal'
import type { RequestAbstract } from '../packages/request/src/types/request'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { ResponseStream } from '../packages/response/src/controllers/ResponseStream'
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
  protected override write(level: LogLevel, message: string, details?: LogDetails): void {
    this.lines.push(`${level}:${message}${details?.Error ? ` (${String(details.Error)})` : ''}`)
  }
}

type RuntimeName = 'node' | 'express' | 'fastify' | 'bun'
const RUNTIMES: RuntimeName[] = ['node', 'express', 'fastify', 'bun']
type App = { listen: (...args: never[]) => Promise<void>, close(options?: { force?: boolean }): Promise<void>, driver: AnyAdapter }
const apps: App[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close({ force: true })
})

function makeApp(runtime: RuntimeName, logger: Logger = new MemoryLogger()) {
  return new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger })
}

async function listen(app: unknown, runtime: RuntimeName): Promise<string> {
  const target = app as App
  apps.push(target)
  if (runtime === 'bun') {
    await Reflect.apply(target.listen, target, [{ port: 0, hostname: '127.0.0.1' }])
    return `http://127.0.0.1:${(target.driver.server as Bun.Server<unknown>).port}`
  }
  if (runtime === 'node') await Reflect.apply(target.listen, target, [{ port: 0, host: '127.0.0.1' }])
  if (runtime === 'express') await Reflect.apply(target.listen, target, [express(), 0, '127.0.0.1'])
  if (runtime === 'fastify') await Reflect.apply(target.listen, target, [fastify(), { port: 0, host: '127.0.0.1' }, () => {}])
  return `http://127.0.0.1:${((target.driver.server as HttpServer).address() as AddressInfo).port}`
}

/** Pedido HTTP cru; devolve o texto até `until` aparecer ou a conexão fechar. */
function raw(url: string, request: string, until?: string): Promise<string> {
  const { port } = new URL(url)
  return new Promise((resolve, reject) => {
    const socket = connect(Number(port), '127.0.0.1', () => socket.write(request))
    let data = ''
    socket.on('data', (chunk) => {
      data += chunk.toString()
      if (until && data.includes(until)) {
        socket.destroy()
        resolve(data)
      }
    })
    socket.on('close', () => resolve(data))
    socket.on('error', reject)
  })
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
// Espera por evento (sem limite de ticks/relógio): determinístico sob carga.
function aborted(signal: AbortSignal): Promise<void> {
  return signal.aborted ? Promise.resolve() : new Promise((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
}
function closed(handle: FileHandle): Promise<void> {
  return handle.fd === -1 ? Promise.resolve() : new Promise((resolve) => (handle as FileHandle & EventEmitter).once('close', () => resolve()))
}

describe('item 1: repeated header lines (appendHeader/appendCookie)', () => {
  test('lines are kept in order, matched without case and emitted after cookies', () => {
    const response = new AsterResponse()
      .setCookie('x', '1')
      .appendCookie('sid=a; Path=/a')
      .appendHeader('set-cookie', 'sid=b; Path=/b')
      .appendHeader('Vary', 'Accept')
    expect(response.getHeaderLines('SET-COOKIE')).toEqual(['sid=a; Path=/a', 'sid=b; Path=/b'])
    expect(response.getHeaderLines('x-none')).toEqual([])
    expect(response.getOutgoing().headers.getSetCookie()).toEqual(['x=1', 'sid=a; Path=/a', 'sid=b; Path=/b'])
    expect(response.getOutgoing().headers.get('vary')).toBe('Accept')
  })

  test('removeHeader drops appended lines (any case) but keeps context.cookies', () => {
    const response = new AsterResponse().setCookie('x', '1').appendCookie('sid=a').appendHeader('Vary', 'Accept')
    response.removeHeader('Set-Cookie')
    expect(response.getHeaderLines('set-cookie')).toEqual([])
    expect(response.getHeaderLines('vary')).toEqual(['Accept'])
    expect(response.getOutgoing().headers.getSetCookie()).toEqual(['x=1'])
  })

  test('HEAD and 204 keep the appended lines without a body', () => {
    const head = new AsterResponse().appendCookie('a=1').appendCookie('a=2; Path=/x').send('hello').asHead().getOutgoing()
    expect(head.body).toBeNull()
    expect(head.headers.getSetCookie()).toEqual(['a=1', 'a=2; Path=/x'])
    const empty = new AsterResponse().status(204).appendCookie('a=1').appendCookie('a=2').send(null as never).getOutgoing()
    expect(empty.headers.getSetCookie()).toEqual(['a=1', 'a=2'])
  })

  for (const runtime of RUNTIMES) {
    test(`${runtime}: two Set-Cookie lines with the same name reach the client`, async () => {
      const app = makeApp(runtime).controller(new Method({ path: '/c' }).handler(({ response }) =>
        response.setCookie('x', '1').appendCookie('sid=a; Path=/a').appendCookie('sid=b; Path=/b; Domain=example.com').send('ok')))
      const base = await listen(app, runtime)
      const res = await fetch(`${base}/c`)
      expect(res.status).toBe(200)
      expect(res.headers.getSetCookie()).toEqual(['x=1', 'sid=a; Path=/a', 'sid=b; Path=/b; Domain=example.com'])
      const head = await fetch(`${base}/c`, { method: 'HEAD' })
      expect(head.headers.getSetCookie()).toHaveLength(3)
    })
  }
})

describe('item 2: app.matchRoute()', () => {
  const app = makeApp('node')
    .controller(new Method({ path: '/users/:id.number', methods: ['get'] }).handler(({ response }) => response.success('user')))
    .controller(new Method({ path: '/static', methods: ['get'] }).handler(({ response }) => response.success('static')))
    .controller(new Method({ path: '/any', methods: ['all'] }).handler(({ response }) => response.success('all')))
    .controller(new Method({ path: '/both', methods: ['all'] }).handler(({ response }) => response.success('all')))
    .controller(new Method({ path: '/both', methods: ['post'] }).handler(({ response }) => response.success('post')))

  test('returns entry, route and parsed params before listen()', () => {
    const match = app.matchRoute('GET', '/users/42?x=1')
    expect(match).toBeInstanceOf(RouteMatch)
    expect(match!.params).toEqual({ id: 42 })
    expect(match!.isDynamic).toBe(true)
    expect(match!.route).toBe(match!.entry.route)
    expect(match!.url).toBe(match!.url)
    expect(app.findRoute('GET', '/users/42')).toBe(match!.entry)
  })

  test('static routes, HEAD fallback, all and misses', () => {
    const fixed = app.matchRoute('get', '/static')!
    expect(fixed.params).toEqual({})
    expect(fixed.url.getPathname()).toBe('/static')
    expect(app.matchRoute('HEAD', '/static')?.entry).toBe(fixed.entry)
    expect(app.matchRoute('DELETE', '/any')?.entry.path).toBe('/any')
    expect(app.matchRoute('POST', '/both')?.entry.methods).toContain('post')
    expect(app.matchRoute('ALL', '/static')).toBeUndefined()
    expect(app.matchRoute('GET', '/nope')).toBeUndefined()
  })

  test('a malformed dynamic value throws only when params is read', async () => {
    const match = app.matchRoute('GET', '/users/abc')!
    expect(match.entry.path).toBe('/users/:id.number')
    expect(() => match.params).toThrow('Invalid numeric value')
    const base = await listen(makeApp('node')
      .controller(new Method({ path: '/users/:id.number', methods: ['get'] }).handler(({ response, url }) => response.success(url.getParams()))), 'node')
    expect(await (await fetch(`${base}/users/7`)).json()).toEqual({ id: 7 })
    expect((await fetch(`${base}/missing`)).status).toBe(404)
  })
})

describe('item 3: replaceable Bun websocket handler', () => {
  function exchange(url: string, message: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url)
      socket.onopen = () => socket.send(message)
      socket.onmessage = (event) => {
        resolve(String(event.data))
        socket.close()
      }
      socket.onerror = () => reject(new Error('websocket error'))
    })
  }
  const upgrade = (ctx: UpgradeContext<Runtime>) => {
    const { raw: request, server } = ctx as UpgradeContext<Runtime.Bun>
    return server.upgrade(request, { data: undefined })
  }

  test('registry: replace/clear notify, are no-ops when unchanged and setBunWebSocket still throws', () => {
    const registry = new UpgradeRegistry()
    let calls = 0
    registry.onChange(() => calls++)
    const first = { message() {} }
    registry.replaceBunWebSocket(first)
    registry.replaceBunWebSocket(first)
    expect(calls).toBe(1)
    expect(() => registry.setBunWebSocket({ message() {} })).toThrow('already registered')
    registry.clearBunWebSocket()
    registry.clearBunWebSocket()
    expect(calls).toBe(2)
    expect(registry.bunWebSocket).toBeUndefined()
  })

  test('replacing while listening reloads (twice in a row) and survives close()/listen()', async () => {
    const app = makeApp('bun')
    app.driver.onUpgrade(upgrade)
    app.driver.upgrades.setBunWebSocket({ message(ws, message) { ws.send(`one:${message}`) } })
    const base = await listen(app, 'bun')
    const ws = () => `${base.replace('http', 'ws')}/socket`
    expect(await exchange(ws(), 'a')).toBe('one:a')

    app.driver.upgrades.replaceBunWebSocket({ message(ws, message) { ws.send(`two:${message}`) } })
    expect(await exchange(ws(), 'b')).toBe('two:b')
    app.driver.upgrades.replaceBunWebSocket({ message(ws, message) { ws.send(`three:${message}`) } })
    expect(await exchange(ws(), 'c')).toBe('three:c')
    // Removido com o servidor no ar: segue o atual até o próximo listen().
    app.driver.upgrades.clearBunWebSocket()
    app.driver.upgrades.replaceBunWebSocket({ message(ws, message) { ws.send(`four:${message}`) } })

    await app.close()
    apps.splice(0)
    const again = await listen(app, 'bun')
    expect(await exchange(`${again.replace('http', 'ws')}/socket`, 'd')).toBe('four:d')
  })

  test('cleared before listen(): Bun.serve gets no websocket', async () => {
    const logger = new MemoryLogger()
    const app = makeApp('bun', logger).controller(new Method({ path: '/socket', methods: ['get'] }).handler(({ response }) => response.status(426).send('no')))
    app.driver.onUpgrade(() => true)
    app.driver.upgrades.replaceBunWebSocket({ message() {} })
    app.driver.upgrades.clearBunWebSocket()
    const base = await listen(app, 'bun')
    const res = await fetch(`${base}/socket`, { headers: { upgrade: 'websocket', connection: 'upgrade' } })
    expect(res.status).toBe(426)
    expect(logger.lines.some((line) => line.includes('no Bun websocket handler is registered'))).toBe(true)
  })

  test('replacing while listen() got params.websocket is logged and ignored', async () => {
    const logger = new MemoryLogger()
    const app = new AsterFlow({ driver: adapters.bun, logger })
    app.driver.onUpgrade(upgrade)
    apps.push(app as unknown as App)
    await app.listen({ port: 0, hostname: '127.0.0.1', websocket: { message(ws: Bun.ServerWebSocket<unknown>, message: string | Buffer) { ws.send(`own:${message}`) } } } as never)
    app.driver.upgrades.replaceBunWebSocket({ message(ws, message) { ws.send(`new:${message}`) } })
    expect(logger.lines.some((line) => line.startsWith('error:A websocket handler was registered after listen()'))).toBe(true)
    expect(await exchange(`ws://127.0.0.1:${app.driver.server!.port}/socket`, 'z')).toBe('own:z')
  })
})

describe('item 4: sliced BunFile on the Node adapter', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-r5-'))
  const file = join(dir, 'data.txt')
  writeFileSync(file, '0123456789')

  test('an existing slice streams with its own length; a missing one is a real ENOENT', async () => {
    const app = makeApp('node')
      .controller(new Method({ path: '/slice', methods: ['get'] }).handler(({ response }) => response.stream(Bun.file(file).slice(2, 7))))
      .controller(new Method({ path: '/missing', methods: ['get'] }).handler(({ response }) => response.stream(Bun.file(join(dir, 'nope')).slice(0, 2))))
    const base = await listen(app, 'node')
    const res = await fetch(`${base}/slice`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-length')).toBe('5')
    expect(await res.text()).toBe('23456')
    expect((await fetch(`${base}/missing`)).status).toBe(500)
  })

  test('ready(): a lazy file without stat() keeps the old ENOENT', async () => {
    const fake = Object.assign(new Blob(['x']), { name: '/fake', exists: async () => false, stat: undefined })
    expect(ResponseStream.ready(fake)).rejects.toMatchObject({ code: 'ENOENT' })
    const present = Object.assign(new Blob(['x']), { name: '/fake', exists: async () => true })
    expect(await ResponseStream.ready(present)).toBeUndefined()
  })
})

describe('item 5: Bun keeps Content-Length for streams of known length', () => {
  test('ReadableStream, async iterator, HEAD and Blob', async () => {
    const bytes = () => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('hello')); controller.close() } })
    async function* chunks() { yield 'hel'; yield 'lo' }
    const app = makeApp('bun')
      .controller(new Method({ path: '/rs', methods: ['get'] }).handler(({ response }) => response.stream(bytes(), { length: 5 })))
      .controller(new Method({ path: '/it', methods: ['get'] }).handler(({ response }) => response.stream(chunks(), { length: 5 })))
      .controller(new Method({ path: '/blob', methods: ['get'] }).handler(({ response }) => response.stream(new Blob(['hello']))))
    const base = await listen(app, 'bun')
    for (const path of ['/rs', '/it', '/blob']) {
      const text = (await raw(base, `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)).toLowerCase()
      expect(text).toContain('content-length: 5')
      expect(text).not.toContain('transfer-encoding')
      expect(text.endsWith('hello')).toBe(true)
    }
    const head = (await raw(base, 'HEAD /rs HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')).toLowerCase()
    expect(head).toContain('content-length: 5')
    expect(head).not.toContain('transfer-encoding')
  })
})

describe('item 6: query accessors', () => {
  const make = (target: string, getSignal?: () => AbortSignal) => {
    const base: RequestAbstract = { getBody: () => ({}), getHeaders: () => ({}), getMethod: () => 'GET', getPathname: () => target, ...(getSignal ? { getSignal } : {}) }
    return new AsterRequest({} as never, base)
  }

  test('path, search and values', () => {
    const request = make('/users?a=1&a=2&e=&name=J%C3%B3#frag')
    expect(request.getPathname()).toBe('/users?a=1&a=2&e=&name=J%C3%B3#frag')
    expect(request.getPath()).toBe('/users')
    expect(request.getSearch()).toBe('?a=1&a=2&e=&name=J%C3%B3')
    expect(request.getQuery('a')).toBe('1')
    expect(request.getQueryAll('a')).toEqual(['1', '2'])
    expect(request.getQuery('e')).toBe('')
    expect(request.getQuery('name')).toBe('Jó')
    expect(request.getQuery('missing')).toBeUndefined()
  })

  test('no query, empty "?" and a fragment only', () => {
    expect(make('/plain').getSearch()).toBe('')
    expect(make('/plain').getPath()).toBe('/plain')
    expect(make('/plain?').getSearch()).toBe('')
    expect(make('/p#x').getPath()).toBe('/p')
    expect(make('/p#x?y=1').getSearch()).toBe('')
    expect(make('/plain').getQueryAll('a')).toEqual([])
  })

  for (const runtime of RUNTIMES) {
    test(`${runtime}: accessors on a real request`, async () => {
      const app = makeApp(runtime).controller(new Method({ path: '/q', methods: ['get'] }).handler(({ request, response }) =>
        response.json({ path: request.getPath(), search: request.getSearch(), a: request.getQuery('a'), all: request.getQueryAll('a') })))
      const base = await listen(app, runtime)
      expect(await (await fetch(`${base}/q?a=1&a=2`)).json()).toEqual({ path: '/q', search: '?a=1&a=2', a: '1', all: ['1', '2'] })
    })
  }
})

describe('item 7: Mixin once', () => {
  test('the same once-mixin registers a single time; a plain one still conflicts', async () => {
    const registry = new ClassRegistry()
    const once = Mixin.into(AsterResponse, { once: true }).overwrite('getStatus', () => 1 as never)
    registry.register(once, 'a')
    registry.register(once, 'a')
    expect(registry.size).toBe(1)
    expect(once.once).toBe(true)

    const plain = Mixin.into(AsterResponse).overwrite('getStatus', () => 2 as never)
    const other = new ClassRegistry()
    other.register(plain, 'b')
    other.register(plain, 'b')
    expect(() => other.lock()).toThrow(MixinConflictError)
  })

  test('a plugin with a once-mixin used with two configs', async () => {
    @Mixin.target(AsterResponse, { once: true })
    class Tagged extends Mixin.of(AsterResponse) {
      tag() { return 'tagged' }
    }
    const plugin = Plugin.create({ name: 'tagger' }).mixin(Tagged)
    const app = makeApp('node')
    const use = (config: object) => Reflect.apply(app.use, app, [plugin, config])
    use({ prefix: '/a' })
    use({ prefix: '/b' })
    app.controller(new Method({ path: '/t', methods: ['get'] }).handler(({ response }) => response.send((response as unknown as { tag(): string }).tag())))
    const base = await listen(app, 'node')
    expect(await (await fetch(`${base}/t`)).text()).toBe('tagged')
    expect(app.classes.size).toBe(1)
  })
})

describe('item 8: request.signal', () => {
  test('DisconnectSignal: destroyed output aborts at once, finished output never aborts', () => {
    expect(DisconnectSignal.from({ destroyed: true, writableFinished: false, once: () => undefined } as never).aborted).toBe(true)
    const output = Object.assign(new EventEmitter(), { destroyed: false, writableFinished: true })
    const signal = DisconnectSignal.from(output as never)
    output.emit('close')
    expect(signal.aborted).toBe(false)
    expect(DisconnectSignal.never().aborted).toBe(false)
  })

  test('a base without getSignal gives a never-aborting, cached signal', () => {
    const request = new AsterRequest({} as never, { getBody: () => ({}), getHeaders: () => ({}), getMethod: () => 'GET', getPathname: () => '/' })
    expect(request.signal.aborted).toBe(false)
    expect(request.signal).toBe(request.signal)
  })

  for (const runtime of RUNTIMES) {
    test(`${runtime}: aborts on client disconnect, not on normal completion`, async () => {
      const signals: AbortSignal[] = []
      async function* forever(signal: AbortSignal) {
        while (!signal.aborted) {
          yield 'x'.repeat(1024)
          await tick()
        }
      }
      const app = makeApp(runtime)
        .controller(new Method({ path: '/ok', methods: ['get'] }).handler(({ request, response }) => {
          signals.push(request.signal)
          return response.send('done')
        }))
        .controller(new Method({ path: '/stream', methods: ['get'] }).handler(({ request, response }) => {
          signals.push(request.signal)
          return response.stream(forever(request.signal))
        }))
      const base = await listen(app, runtime)
      expect(await (await fetch(`${base}/ok`)).text()).toBe('done')
      await tick()
      expect(signals[0]!.aborted).toBe(false)

      await raw(base, 'GET /stream HTTP/1.1\r\nHost: x\r\n\r\n', 'xxxx')
      await aborted(signals[1]!)
      expect(signals[1]!.aborted).toBe(true)
    })
  }
})

describe('item 9: a FileHandle stream releases its descriptor', () => {
  test('node: the fd is closed after the response finishes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aster-r5-fd-'))
    const file = join(dir, 'f.txt')
    writeFileSync(file, 'abcdef')
    const handle = await open(file)
    const app = makeApp('node').controller(new Method({ path: '/fd', methods: ['get'] }).handler(({ response }) =>
      response.stream(handle.createReadStream({ start: 1, end: 3 }), { length: 3 })))
    const base = await listen(app, 'node')
    const done = closed(handle)
    expect(await (await fetch(`${base}/fd`)).text()).toBe('bcd')
    await done
    expect(handle.fd).toBe(-1)
  })
})
