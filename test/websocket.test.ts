import { afterEach, describe, expect, test } from 'bun:test'
import { WebSocketTestHelpers } from './websocket-helpers'
import express from 'express'
import fastify from 'fastify'
import { IncomingMessage, Server as HttpServerClass, type Server as HttpServer } from 'http'
import { EventEmitter } from 'events'
import { c } from 'kfg'
import { connect, Socket, type AddressInfo } from 'net'
import { Duplex } from 'stream'
import { WebSocket } from 'ws'
import { z } from 'zod'
import { z as z4 } from 'zod4'
import { AsterFlow, ErrorLog, Logger, type LogDetails, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { Adapter } from '../packages/adapter/src/controllers/Adapter'
import { Runtime, type AnyAdapter } from '../packages/adapter/src/types/adapter'
import { AsterResponse } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'
import {
  DEFAULT_CONFIG,
  WebSocketCloseCode,
  WebSocketConnection,
  WebSocketError,
  WebSocketHub,
  websocketPlugin,
  type AnyWebSocketRouteOptions,
  type WebSocketConfig
} from '../plugins/websocket/src/index'
// Internals (outside the public barrel).
import { Heartbeat } from '../plugins/websocket/src/controllers/Heartbeat'
import { WebSocketHandshake } from '../plugins/websocket/src/controllers/WebSocketHandshake'
import { WebSocketMessage } from '../plugins/websocket/src/controllers/WebSocketMessage'
import { WebSocketRouter } from '../plugins/websocket/src/controllers/WebSocketRouter'
import { NodeTransport } from '../plugins/websocket/src/controllers/WebSocketTransport'
import { RawResponse } from '../plugins/websocket/src/controllers/RawResponse'
import type { WebSocketCoreMatch, WebSocketRouteMatch } from '../plugins/websocket/src/types/websocketRouter'
import type { WebSocketTransport } from '../plugins/websocket/src/types/websocketTransport'
import { WebSocketUpgrader } from '../plugins/websocket/src/controllers/WebSocketUpgrader'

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

const KEY = 'dGhlIHNhbXBsZSBub25jZQ=='

const until = WebSocketTestHelpers.until.bind(WebSocketTestHelpers)

/** `ws` client that stores messages and the close. */
class Client {
  readonly messages: string[] = []
  readonly socket: WebSocket
  readonly opened: Promise<void>
  readonly closed: Promise<{ code: number, reason: string }>
  #waiters: Array<() => void> = []

  constructor(url: string, options: ConstructorParameters<typeof WebSocket>[2] & { protocols?: string[] } = {}) {
    this.socket = new WebSocket(url, options.protocols ?? [], options)
    this.opened = new Promise((resolve, reject) => {
      this.socket.once('open', () => resolve())
      this.socket.once('error', reject)
    })
    this.closed = new Promise((resolve) => this.socket.once('close', (code, reason) => resolve({ code, reason: reason.toString() })))
    this.socket.on('message', (data, isBinary) => {
      this.messages.push(isBinary ? `bin:${[...new Uint8Array(data as Buffer)].join(',')}` : data.toString())
      for (const wake of this.#waiters.splice(0)) wake()
    })
  }

  async next(count = 1): Promise<string[]> {
    while (this.messages.length < count) await new Promise<void>((resolve) => this.#waiters.push(resolve))
    return this.messages.splice(0, count)
  }

  send(data: string | Uint8Array) { this.socket.send(data) }
}

/** Raw upgrade request; returns everything the server wrote. */
function raw(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(request))
    let data = ''
    socket.on('data', (chunk) => { data += chunk.toString() })
    socket.on('close', () => resolve(data))
    socket.on('error', (err) => (err as NodeJS.ErrnoException).code === 'ECONNRESET' ? resolve(data) : reject(err))
  })
}

function handshake(path: string, extra: Record<string, string> = {}, method = 'GET'): string {
  const headers = { Host: 'localhost', Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': KEY, ...extra }
  const lines = Object.entries(headers).filter(([, value]) => value !== '').map(([name, value]) => `${name}: ${value}`)
  return `${method} ${path} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`
}

const apps: Array<{ close(options?: { force?: boolean }): Promise<void> }> = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close({ force: true })
})


const handlerErrors: string[] = []
const bigSends: string[] = []
const echoSchema = z.object({ text: z.string() })
/** Releases the `/slow` route's `open` (no timers). */
const slowGate = { release: () => {}, promise: Promise.resolve() }
function resetSlowGate() { slowGate.promise = new Promise<void>((resolve) => { slowGate.release = resolve }) }

function routes() {
  return [
    new Method({ path: '/chat/:room' }).ws({
      schema: echoSchema,
      upgrade: (request) => request.getHeaders()['x-deny'] ? false : { user: request.getHeaders()['x-user'] ?? 'anon' },
      open(conn) {
        conn.join(conn.params.room)
        conn.json({ hello: conn.params.room, user: conn.data.user, test: conn.request.getHeaders()['x-test'] ?? null, id: typeof conn.id })
      },
      message(conn, data) {
        if (data.text === 'boom') throw new Error('boom')
        if (data.text === 'reject') return Promise.reject(new Error('async boom'))
        if (data.text === 'room') {
          conn.publish(conn.params.room, `room:${conn.params.room}`, { exceptSelf: true })
          return
        }
        conn.json({ echo: data.text })
      },
      error(_conn, err) { handlerErrors.push(err.message) }
    }),
    new Method({ path: '/raw' }).ws({
      maxPayload: 8,
      message(conn, data) { conn.send(typeof data === 'string' ? `text:${data}` : data) }
    }),
    new Method({ path: '/hybrid' }).ws({ open(conn) { conn.send('ws') } }).handler(({ response }) => response.success({ http: true })),
    new Method({ path: '/kfg' }).ws({
      schema: c.object({ n: c.number() }),
      message(conn, data) { conn.json({ double: data.n * 2 }) }
    }),
    new Method({ path: '/zod4' }).ws({
      schema: z4.object({ n: z4.number() }),
      message(conn, data) { conn.json({ double: data.n * 2 }) }
    }),
    new Method({ path: '/auth-error' }).ws({ upgrade() { throw new Error('auth exploded') } }),
    new Method({ path: '/origin' }).ws({ origins: ['https://good.example'] }),
    new Method({ path: '/plain' }).handler(({ response }) => response.success({ plain: true })),
    new Method({ path: '/slow' }).ws<undefined, { ready: boolean }>({
      upgrade: () => ({ ready: false }),
      async open(conn) {
        // Only finishes after message 'a' arrives: proves it waits for open
        await slowGate.promise
        conn.data.ready = true
      },
      async message(conn, data) {
        if (data === 'a') await Promise.resolve()
        conn.send(`${conn.data.ready ? 'ready' : 'early'}:${String(data)}`)
      }
    }),
    new Method({ path: '/big' }).ws({
      open(conn) {
        bigSends.push(conn.send('x'.repeat(16 * 1024 * 1024)))
      }
    }),
    new Method({ path: '/n/:id.number' }).ws({
      open(conn) { conn.json({ id: conn.params.id, type: typeof conn.params.id }) }
    }),
    new Method({ path: '/forbidden' }).ws({
      upgrade() { throw new WebSocketError(403, 'NOPE', 'custom rejection') }
    })
  ]
}

interface NodeTarget {
  name: string
  driver: AnyAdapter
  listen(app: LooseApp): Promise<void>
}

const nodeTargets: NodeTarget[] = [
  { name: 'node', driver: adapters.node, listen: (app) => app.listen({ port: 0, host: '127.0.0.1' }) },
  { name: 'express', driver: adapters.express, listen: (app) => listenWith(app, express(), 0, '127.0.0.1') },
  { name: 'fastify', driver: adapters.fastify, listen: (app) => listenWith(app, fastify(), { port: 0, host: '127.0.0.1' }, () => {}) }
]

function makeApp(driver: AnyAdapter, config: Partial<WebSocketConfig> = {}, logger = new MemoryLogger()) {
  const app = new AsterFlow({ driver: driver as Adapter<Runtime.Node>, logger }).use(websocketPlugin, config)
  for (const route of routes()) app.controller(route)
  apps.push(app)
  return app
}
type LooseApp = ReturnType<typeof makeApp>
/** `listen` with each target's adapter arguments (express/fastify receive the framework instance). */
const listenWith = (app: LooseApp, ...args: unknown[]) => Reflect.apply(app.listen, app, args) as Promise<void>

const portOf = (app: LooseApp) => ((app.driver.server as HttpServer).address() as AddressInfo).port

describe.each(nodeTargets)('websocket on $name', (target) => {
  test('open sees params, headers and upgrade data; JSON echo round trip with zod', async () => {
    const app = makeApp(target.driver)
    await target.listen(app)
    const client = new Client(`ws://127.0.0.1:${portOf(app)}/chat/lobby`, { headers: { 'x-test': 'yes', 'x-user': 'ana' } })
    expect(JSON.parse((await client.next())[0]!)).toEqual({ hello: 'lobby', user: 'ana', test: 'yes', id: 'string' })
    client.send(JSON.stringify({ text: 'hi' }))
    expect(await client.next()).toEqual(['{"echo":"hi"}'])
    expect(app.websocket.size).toBe(1)
    client.socket.close(1000)
    expect((await client.closed).code).toBe(1000)
    await until(() => app.websocket.size === 0, 'all sockets closed')
    expect([...app.websocket.rooms()]).toEqual([])
  })

  test('handshake errors and plain HTTP', async () => {
    const app = makeApp(target.driver)
    await target.listen(app)
    const port = portOf(app)

    const version = await raw(port, handshake('/chat/a', { 'Sec-WebSocket-Version': '8' }))
    expect(version).toStartWith('HTTP/1.1 426 Upgrade Required')
    expect(version.toLowerCase()).toContain('sec-websocket-version: 13')
    const key = await raw(port, handshake('/chat/a', { 'Sec-WebSocket-Key': 'short' }))
    expect(key).toStartWith('HTTP/1.1 400 Bad Request')
    expect(key).toContain('"code":"WS_INVALID_KEY"')
    expect(await raw(port, handshake('/origin', { Origin: 'https://evil.example' }))).toStartWith('HTTP/1.1 403 Forbidden')
    const unauthorized = await raw(port, handshake('/chat/a', { 'x-deny': '1' }))
    expect(unauthorized).toStartWith('HTTP/1.1 401 Unauthorized')
    expect(unauthorized.toLowerCase()).toContain('www-authenticate: bearer')
    expect(await raw(port, handshake('/auth-error'))).toStartWith('HTTP/1.1 500 Internal Server Error')
    const custom = await raw(port, handshake('/forbidden'))
    expect(custom).toStartWith('HTTP/1.1 403 Forbidden')
    expect(custom).toContain('"code":"NOPE"')

    const plain = await fetch(`http://127.0.0.1:${port}/chat/a`)
    expect(plain.status).toBe(426)
    expect(plain.headers.get('upgrade')).toBe('websocket')
    expect(((await (await fetch(`http://127.0.0.1:${port}/hybrid`)).json()) as { http: boolean }).http).toBe(true)
    expect((await fetch(`http://127.0.0.1:${port}/plain`)).status).toBe(200)
  })

  test('typed path params: a valid id opens with a number; an invalid id gets 400 at the handshake', async () => {
    const app = makeApp(target.driver)
    await target.listen(app)
    const port = portOf(app)
    const client = new Client(`ws://127.0.0.1:${port}/n/5?q=1`)
    expect(JSON.parse((await client.next())[0]!)).toEqual({ id: 5, type: 'number' })
    client.socket.close()
    await client.closed
    const invalid = await raw(port, handshake('/n/abc'))
    expect(invalid).toStartWith('HTTP/1.1 400 Bad Request')
    expect(invalid).toContain('"code":"WS_INVALID_PARAMS"')
    expect(invalid).not.toContain('101')
    await until(() => app.websocket.size === 0, 'all sockets closed')
  })

  test('unknown paths and routes without .ws() are not hijacked; non-GET upgrades get 400', async () => {
    const app = makeApp(target.driver)
    await target.listen(app)
    const port = portOf(app)
    // No handler takes over the upgrade: today the core answers 426 (Bun gives 404).
    // Accepts both so it does not break when the core starts answering 404.
    const missing = await raw(port, handshake('/missing'))
    expect(missing).toMatch(/^HTTP\/1\.1 (404|426)/)
    const plain = await raw(port, handshake('/plain'))
    expect(plain).not.toStartWith('HTTP/1.1 101')
    expect(plain).toMatch(/^HTTP\/1\.1 (404|426)/)
    expect(app.websocket.size).toBe(0)
    const post = await raw(port, handshake('/chat/a', {}, 'POST'))
    expect(post).toStartWith('HTTP/1.1 400 Bad Request')
    expect(post).toContain('"code":"WS_INVALID_METHOD"')
  })
})

describe('websocket on node (behaviour)', () => {
  const driver = adapters.node
  const listen = (app: LooseApp) => app.listen({ port: 0, host: '127.0.0.1' })

  test('invalid messages, binary, payload limits and handler errors', async () => {
    const logger = new MemoryLogger()
    const app = makeApp(driver, {}, logger)
    await listen(app)
    const url = `ws://127.0.0.1:${portOf(app)}`

    const badJson = new Client(`${url}/chat/a`)
    await badJson.next()
    badJson.send('{nope')
    expect((await badJson.closed).code).toBe(WebSocketCloseCode.INVALID_PAYLOAD)

    const badShape = new Client(`${url}/chat/a`)
    await badShape.next()
    badShape.send(JSON.stringify({ text: 1 }))
    // Fixed reason: the schema error does not leak to the client.
    expect(await badShape.closed).toEqual({ code: 1007, reason: 'Invalid message' })

    const binary = new Client(`${url}/chat/a`)
    await binary.next()
    binary.send(new Uint8Array([1, 2]))
    expect((await binary.closed).code).toBe(WebSocketCloseCode.UNSUPPORTED_DATA)

    const rawClient = new Client(`${url}/raw`)
    await rawClient.opened
    rawClient.send('hey')
    rawClient.send(new Uint8Array([7, 8]))
    expect(await rawClient.next(2)).toEqual(['text:hey', 'bin:7,8'])
    rawClient.send('x'.repeat(20))
    expect((await rawClient.closed).code).toBe(WebSocketCloseCode.MESSAGE_TOO_BIG)

    const thrower = new Client(`${url}/chat/a`)
    await thrower.next()
    thrower.send(JSON.stringify({ text: 'boom' }))
    expect((await thrower.closed).code).toBe(WebSocketCloseCode.INTERNAL_ERROR)
    const rejecter = new Client(`${url}/chat/a`)
    await rejecter.next()
    rejecter.send(JSON.stringify({ text: 'reject' }))
    expect((await rejecter.closed).code).toBe(1011)
    expect(logger.lines.some((line) => line.includes('async boom'))).toBe(true)
    expect(handlerErrors).toContain('boom')

    for (const path of ['/kfg', '/zod4']) {
      const client = new Client(`${url}${path}`)
      await client.opened
      client.send(JSON.stringify({ n: 21 }))
      expect(await client.next()).toEqual(['{"double":42}'])
      client.send(JSON.stringify({ n: 'x' }))
      expect(await client.closed).toEqual({ code: 1007, reason: 'Invalid message' })
    }
  })

  test('invalidMessage: \'error\' sends an error frame and keeps the socket open', async () => {
    const app = makeApp(driver, { invalidMessage: 'error' })
    await listen(app)
    const client = new Client(`ws://127.0.0.1:${portOf(app)}/chat/a`)
    await client.next()
    client.send('{nope')
    expect(JSON.parse((await client.next())[0]!)).toEqual({ error: 'INVALID_MESSAGE', message: 'Invalid JSON' })
    client.send(JSON.stringify({ text: 1 }))
    const invalid = JSON.parse((await client.next())[0]!) as { error: string, message: string, issues: Array<{ path: unknown[] }> }
    expect(invalid).toMatchObject({ error: 'INVALID_MESSAGE', message: 'Invalid message' })
    expect(invalid.issues).toHaveLength(1)
    expect(invalid.issues[0]!.path).toEqual(['text'])
    expect(invalid.issues[0]).toMatchObject({ path: ['text'], code: 'invalid_type' })
    client.send(JSON.stringify({ text: 'still' }))
    expect(await client.next()).toEqual(['{"echo":"still"}'])
    client.socket.close()
  })

  test('rooms, publish exceptSelf and broadcast', async () => {
    const app = makeApp(driver)
    await listen(app)
    const url = `ws://127.0.0.1:${portOf(app)}`
    const [a, b, c] = [new Client(`${url}/chat/red`), new Client(`${url}/chat/red`), new Client(`${url}/chat/blue`)]
    await Promise.all([a.next(), b.next(), c.next()])
    expect(app.websocket.room('red').size).toBe(2)

    a.send(JSON.stringify({ text: 'room' }))
    expect(await b.next()).toEqual(['room:red'])
    expect(app.websocket.broadcast('all')).toBe(3)
    expect(app.websocket.room('blue').send({ only: 'blue' })).toBe(1)
    expect(await c.next(2)).toEqual(['all', '{"only":"blue"}'])
    expect(await a.next()).toEqual(['all'])

    b.socket.close()
    await b.closed
    await until(() => app.websocket.room('red').size === 1, 'one member in room red')
    expect(app.websocket.size).toBe(2)
  })

  test('subprotocol negotiation picks the first server-supported protocol', async () => {
    const app = makeApp(driver, { protocols: ['v2', 'v1'] })
    await listen(app)
    const client = new Client(`ws://127.0.0.1:${portOf(app)}/hybrid`, { protocols: ['v1', 'v2'] })
    await client.opened
    expect(client.socket.protocol).toBe('v2')
    expect([...app.websocket.connections()][0]!.protocol).toBe('v2')
    client.socket.close()
  })

  test('heartbeat terminates a client that never answers ping', async () => {
    const terminated: unknown[] = []
    const original = NodeTransport.prototype.terminate
    NodeTransport.prototype.terminate = function (this: NodeTransport) {
      terminated.push(this)
      original.call(this)
    }
    try {
      const app = makeApp(driver, { heartbeatInterval: 20 })
      await listen(app)
      // A raw TCP client does the handshake and never answers the pings; `raw`
      // only resolves when the server closes the socket (there is no client timeout).
      const reply = await raw(portOf(app), handshake('/hybrid'))
      expect(reply).toStartWith('HTTP/1.1 101')
      expect(terminated).toHaveLength(1)
      await until(() => app.websocket.size === 0, 'all sockets closed')
    } finally {
      NodeTransport.prototype.terminate = original
    }
  })

  test('async open finishes before messages, and messages run in order', async () => {
    const app = makeApp(driver)
    await listen(app)
    resetSlowGate()
    const client = new Client(`ws://127.0.0.1:${portOf(app)}/slow`)
    await client.opened
    client.send('a')
    client.send('b')
    await until(() => [...app.websocket.connections()].length === 1, 'one connection')
    slowGate.release()
    expect(await client.next(2)).toEqual(['ready:a', 'ready:b'])
    client.socket.close()
  })

  test('send() reports queued under backpressure and drain fires on Node', async () => {
    // Under `bun test` the `ws` package is Bun's native shim, whose bufferedAmount
    // does not return to 0 and which does not call every write callback: here
    // the real send and the transport are checked with a fake `ws` socket. The drain
    // with the real `ws` on Node is in test/websocket-node.test.ts.
    const app = makeApp(driver)
    await listen(app)
    bigSends.length = 0
    const client = new Client(`ws://127.0.0.1:${portOf(app)}/big`)
    const [message] = await client.next()
    expect(message).toHaveLength(16 * 1024 * 1024)
    expect(['sent', 'queued']).toContain(bigSends[0]!)
    client.socket.close()

    const callbacks: Array<() => void> = []
    const fake = Object.assign(new EventEmitter(), {
      readyState: 1,
      bufferedAmount: 0,
      send(_data: unknown, cb: () => void) { callbacks.push(cb); this.bufferedAmount += 10 },
      close() {},
      terminate() {},
      ping() {}
    })
    const transport = new NodeTransport(fake)
    const drained: number[] = []
    transport.onDrain = () => drained.push(fake.bufferedAmount)
    const conn = new WebSocketConnection({ transport, request: WebSocketTestHelpers.request(), params: {}, data: {}, route: { drain: () => { drained.push(-1) } }, config: DEFAULT_CONFIG, hub: new WebSocketHub() })
    expect(conn.send('a')).toBe('queued')
    expect(conn.send('b')).toBe('queued')
    fake.bufferedAmount = 10
    callbacks[0]!()
    expect(drained).toEqual([])
    fake.bufferedAmount = 0
    callbacks[1]!()
    callbacks[1]!()
    expect(drained).toEqual([0])
    fake.emit('pong')
    expect(transport.isAlive).toBe(true)
    fake.send = function (_data: unknown, cb: () => void) { cb() }
    expect(transport.send('abc')).toBe(3)
    expect(transport.send('')).toBe(1)
    expect(transport.send(new Uint8Array(4))).toBe(4)
  })

  test('NodeTransport.bind forwards ws events (message, error, drain, close) to the connection', () => {
    const fake = Object.assign(new EventEmitter(), { readyState: 1, bufferedAmount: 0, send() {}, close() {}, terminate() {}, ping() {} })
    const transport = new NodeTransport(fake)
    const calls: unknown[][] = []
    transport.bind({
      handleMessage: (...args) => calls.push(['message', ...args]),
      handleDrain: () => calls.push(['drain']),
      handleSocketError: (error) => calls.push(['error', error.message]),
      handleClose: (code, reason) => calls.push(['close', code, reason])
    }, () => calls.push(['onClose']))
    fake.emit('message', Buffer.from('héllo'), false)
    fake.emit('message', Buffer.from([1, 2]), true)
    fake.emit('error', new Error('Invalid WebSocket frame: invalid opcode 3'))
    transport.onDrain?.()
    fake.emit('close', 1002, Buffer.from('bye'))
    expect(calls).toEqual([
      ['message', 'héllo', false, 6],
      ['message', new Uint8Array([1, 2]), true, 2],
      ['error', 'Invalid WebSocket frame: invalid opcode 3'],
      ['drain'],
      ['onClose'],
      ['close', 1002, 'bye']
    ])
  })

  test('route maxPayload is enforced by ws while receiving (one server per limit)', async () => {
    const app = makeApp(driver)
    await listen(app)
    const url = `ws://127.0.0.1:${portOf(app)}`
    const small = new Client(`${url}/raw`)
    const big = new Client(`${url}/hybrid`)
    await Promise.all([small.opened, big.next()])
    big.send('y'.repeat(64))
    small.send('y'.repeat(64))
    expect((await small.closed).code).toBe(WebSocketCloseCode.MESSAGE_TOO_BIG)
    big.socket.close()
    expect((await big.closed).code).not.toBe(WebSocketCloseCode.MESSAGE_TOO_BIG)
  })

  test('origin policies: trustProxy and a predicate after allowMissingOrigin', async () => {
    const app = makeApp(driver, { trustProxy: true, allowMissingOrigin: false })
    await listen(app)
    const port = portOf(app)
    const proxied = new Client(`ws://127.0.0.1:${port}/hybrid`, { headers: { Origin: 'https://public.example', 'X-Forwarded-Host': 'public.example, inner' } })
    expect(await proxied.next()).toEqual(['ws'])
    proxied.socket.close()
    expect(await raw(port, handshake('/hybrid', { Origin: 'https://public.example' }))).toStartWith('HTTP/1.1 403')
    expect(await raw(port, handshake('/hybrid'))).toStartWith('HTTP/1.1 403')
  })

  test('app.close() sends 1001; stragglers are terminated after closeTimeout; listen again works', async () => {
    const app = makeApp(driver, { closeTimeout: 50 })
    await listen(app)
    const a = new Client(`ws://127.0.0.1:${portOf(app)}/hybrid`)
    const b = new Client(`ws://127.0.0.1:${portOf(app)}/hybrid`)
    await Promise.all([a.next(), b.next()])
    await app.close()
    expect(await a.closed).toEqual({ code: 1001, reason: 'Server shutting down' })
    expect((await b.closed).code).toBe(1001)
    expect(app.websocket.size).toBe(0)

    await listen(app)
    const again = new Client(`ws://127.0.0.1:${portOf(app)}/hybrid`)
    expect(await again.next()).toEqual(['ws'])
    expect(app.driver.upgrades.size).toBe(1)
    await app.close()
    expect((await again.closed).code).toBe(1001)
  })
})

/** Fake transport for unit tests. */
class FakeTransport implements WebSocketTransport {
  readyState = 1
  bufferedAmount = 0
  sendResult = 5
  readonly sent: Array<string | Uint8Array> = []
  readonly closes: Array<[number, string]> = []
  terminated = 0
  send(data: string | Uint8Array) { this.sent.push(data); return this.sendResult }
  close(code: number, reason: string) { this.closes.push([code, reason]); this.readyState = 2 }
  terminate() { this.terminated++; this.readyState = 3 }
}

function fakeConnection(route: Partial<AnyWebSocketRouteOptions> = {}, config: Partial<WebSocketConfig> = {}, hub = new WebSocketHub()) {
  const transport = new FakeTransport()
  const conn = new WebSocketConnection({
    transport,
    request: WebSocketTestHelpers.request(),
    params: {},
    data: {},
    route: route as AnyWebSocketRouteOptions,
    config: { ...DEFAULT_CONFIG, ...config },
    hub
  })
  return { conn, transport, hub }
}

describe('WebSocketHandshake', () => {
  const ok = { upgrade: 'websocket', connection: 'keep-alive, Upgrade', 'sec-websocket-version': '13', 'sec-websocket-key': KEY, 'sec-websocket-protocol': 'a, b' }
  const code = (fn: () => unknown) => {
    try {
      fn()
    } catch (err) {
      return `${(err as WebSocketError).status}:${(err as WebSocketError).code}`
    }
    return 'ok'
  }

  test('validate accepts mixed-case multi-token headers', () => {
    expect(WebSocketHandshake.validate({ method: 'get', headers: { ...ok, upgrade: 'WebSocket' }, httpVersion: '1.1' })).toEqual({ key: KEY, protocols: ['a', 'b'] })
    expect(WebSocketHandshake.validate({ method: 'GET', headers: { ...ok, 'sec-websocket-version': ['13'], 'sec-websocket-protocol': undefined } }).protocols).toEqual([])
  })

  test.each([
    [{ method: 'POST', headers: ok }, '400:WS_INVALID_METHOD'],
    [{ method: 'GET', headers: ok, httpVersion: '1.0' }, '400:WS_INVALID_HTTP_VERSION'],
    [{ method: 'GET', headers: { ...ok, upgrade: 'h2c' } }, '426:WS_UPGRADE_REQUIRED'],
    [{ method: 'GET', headers: { ...ok, connection: 'keep-alive' } }, '400:WS_INVALID_CONNECTION'],
    [{ method: 'GET', headers: { ...ok, 'sec-websocket-version': '8' } }, '426:WS_UNSUPPORTED_VERSION'],
    [{ method: 'GET', headers: { ...ok, 'sec-websocket-version': undefined } }, '426:WS_UNSUPPORTED_VERSION'],
    [{ method: 'GET', headers: { ...ok, 'sec-websocket-key': undefined } }, '400:WS_INVALID_KEY'],
    [{ method: 'GET', headers: { ...ok, 'sec-websocket-key': 'AAAAAAAAAAAAAAAAAAAAAAAAAA==' } }, '400:WS_INVALID_KEY']
  ])('validate rejects %#', (input, expected) => {
    expect(code(() => WebSocketHandshake.validate(input))).toBe(expected)
  })

  test('checkOrigin policies', () => {
    expect(WebSocketHandshake.checkOrigin(undefined, undefined)).toBe(true)
    expect(WebSocketHandshake.checkOrigin('', undefined, { allowMissing: false })).toBe(false)
    expect(WebSocketHandshake.checkOrigin('http://LOCALHOST:3000', undefined, { host: 'localhost:3000' })).toBe(true)
    expect(WebSocketHandshake.checkOrigin('https://example.com', undefined, { host: 'Example.com:443' })).toBe(true)
    expect(WebSocketHandshake.checkOrigin('http://example.com', undefined, { host: 'example.com:80' })).toBe(true)
    expect(WebSocketHandshake.checkOrigin('https://example.com', undefined, { host: 'example.com:80' })).toBe(false)
    expect(WebSocketHandshake.checkOrigin('http://other:3000', undefined, { host: 'localhost:3000' })).toBe(false)
    expect(WebSocketHandshake.checkOrigin('http://a', undefined)).toBe(false)
    expect(WebSocketHandshake.checkOrigin('null', undefined, { host: 'a' })).toBe(false)
    expect(WebSocketHandshake.checkOrigin('null', ['null'])).toBe(true)
    // Predicate without a request (direct call): receives `undefined`, as the type declares
    const seen: unknown[] = []
    expect(WebSocketHandshake.checkOrigin('http://a', (_origin, request) => { seen.push(request); return request === undefined })).toBe(true)
    expect(seen).toEqual([undefined])
    expect(WebSocketHandshake.checkOrigin('https://good.example:443', ['https://GOOD.example'])).toBe(true)
    expect(WebSocketHandshake.checkOrigin('https://bad.example', ['https://good.example'])).toBe(false)
    expect(WebSocketHandshake.checkOrigin('x', ['X'])).toBe(true)
    expect(WebSocketHandshake.checkOrigin('not a url', undefined, { host: 'a' })).toBe(false)
    expect(WebSocketHandshake.checkOrigin('a', (origin: string) => origin === 'a')).toBe(true)
    // Without Origin, `allowMissing` decides before the predicate.
    expect(WebSocketHandshake.checkOrigin(undefined, () => true, { allowMissing: false })).toBe(false)
    expect(WebSocketHandshake.checkOrigin(undefined, () => false)).toBe(true)
    expect(WebSocketHandshake.effectiveHost({ host: 'inner', 'x-forwarded-host': 'pub, b' }, true)).toBe('pub')
    expect(WebSocketHandshake.effectiveHost({ host: 'inner', 'x-forwarded-host': 'pub' }, false)).toBe('inner')
    expect(WebSocketHandshake.effectiveHost({ host: ['inner'] }, true)).toBe('inner')
    expect(WebSocketHandshake.isValidKey(KEY)).toBe(true)
    expect(WebSocketHandshake.selectProtocol(['a'], undefined)).toBeUndefined()
  })
})

describe('WebSocketMessage and WebSocketCloseCode', () => {
  test('parse branches', () => {
    expect(WebSocketMessage.parse('hi', false)).toEqual({ ok: true, data: 'hi' })
    expect(WebSocketMessage.parse(new Uint8Array([104, 105]), false)).toEqual({ ok: true, data: 'hi' })
    expect(WebSocketMessage.parse('hi', true)).toEqual({ ok: true, data: new Uint8Array([104, 105]) })
    expect(WebSocketMessage.parse(new Uint8Array([1]), true)).toEqual({ ok: true, data: new Uint8Array([1]) })
    expect(WebSocketMessage.parse('abc', false, { maxPayload: 2 })).toMatchObject({ ok: false, code: 1009 })
    expect(WebSocketMessage.parse(new Uint8Array([123, 125]), false, { schema: z.object({}) })).toEqual({ ok: true, data: {} })
    const refused = WebSocketMessage.parse('{"text":"secret-value"}', false, { schema: z.object({ text: z.number() }) })
    expect(refused).toMatchObject({ ok: false, code: 1007, message: 'Invalid message', issues: [{ path: ['text'], code: 'invalid_type' }] })
    expect(JSON.stringify(refused)).not.toContain('secret-value')
    expect(WebSocketMessage.parse('abc', false, { maxPayload: 5, size: 9 })).toMatchObject({ ok: false, code: 1009 })
    expect(WebSocketMessage.parse(new Uint8Array(3), true, { maxPayload: 2 })).toMatchObject({ ok: false, code: 1009 })
    expect(WebSocketMessage.serialize(new ArrayBuffer(2))).toEqual(new Uint8Array(2))
    expect(WebSocketMessage.serialize(1)).toBe('1')
  })

  test('close codes and reasons', () => {
    expect([1000, 1003, 1007, 1014, 3000, 4999].every((c) => WebSocketCloseCode.isValid(c))).toBe(true)
    expect([999, 1004, 1005, 1006, 1015, 2000, 5000, 1000.5].some((c) => WebSocketCloseCode.isValid(c))).toBe(false)
    expect(() => WebSocketCloseCode.assert(1006)).toThrow(RangeError)
    expect(WebSocketCloseCode.truncateReason('ok')).toBe('ok')
    const long = 'é'.repeat(100)
    const cut = WebSocketCloseCode.truncateReason(long)
    expect(new TextEncoder().encode(cut).byteLength).toBe(122)
  })
})

describe('WebSocketConnection and WebSocketHub (fakes)', () => {
  test('send status mapping and backpressure', () => {
    const { conn, transport } = fakeConnection()
    expect(conn.send('a')).toBe('sent')
    transport.sendResult = -1
    expect(conn.send({ a: 1 })).toBe('queued')
    transport.sendResult = 0
    expect(conn.json('x')).toBe('dropped')
    expect(transport.sent).toEqual(['a', '{"a":1}', '"x"'])
    transport.bufferedAmount = DEFAULT_CONFIG.maxBufferedAmount + 1
    expect(conn.bufferedAmount).toBe(transport.bufferedAmount)
    expect(conn.send('b')).toBe('dropped')
    expect(transport.closes).toEqual([])

    const closing = fakeConnection({}, { backpressure: 'close' })
    closing.transport.bufferedAmount = Infinity
    expect(closing.conn.send('b')).toBe('dropped')
    expect(closing.transport.closes).toEqual([[1008, 'Backpressure limit exceeded']])
    expect(closing.conn.send('c')).toBe('closed')
  })

  test('close validation, terminate and idempotent handleClose', async () => {
    const closed: number[] = []
    const { conn, transport, hub } = fakeConnection({ close: (_c, code) => { closed.push(code); throw new Error('ignored') } })
    expect(() => conn.close(1005)).toThrow(RangeError)
    await conn.handleOpen()
    conn.join('r').join('s')
    expect(hub.size).toBe(1)
    expect([...conn.rooms]).toEqual(['r', 's'])
    expect(hub.roomsOf(conn)).toBe(conn.rooms)
    conn.leave('s')
    expect([...hub.rooms()]).toEqual(['r'])
    conn.close(4000, 'x'.repeat(200))
    expect(transport.closes[0]![1]).toHaveLength(123)
    conn.close()
    expect(transport.closes).toHaveLength(1)
    conn.handleClose(4000, 'bye')
    conn.handleClose(4000, 'bye')
    expect(closed).toEqual([4000])
    expect(conn.readyState).toBe(3)
    expect(conn.rooms.size).toBe(0)
    expect(hub.members('r').size).toBe(0)
    conn.terminate()
    expect(transport.terminated).toBe(0)
    conn.leave('never')
    conn.join('late')
    expect(hub.members('late')).toBe(hub.members('other'))
    expect([...hub.rooms()]).toEqual([])
    await conn.closed
  })

  test('open/drain/error handlers', async () => {
    const seen: string[] = []
    const { conn, transport } = fakeConnection({
      open() { throw 'open failed' },
      drain() { seen.push('drain') },
      error(_c, err) { seen.push(err.message) }
    })
    await conn.handleOpen()
    conn.handleDrain()
    expect(seen).toEqual(['open failed', 'drain'])
    expect(transport.closes).toEqual([[1011, 'Internal error']])
    conn.handleError(new Error('again'))
    expect(transport.closes).toHaveLength(1)
    const noHandlers = fakeConnection()
    noHandlers.conn.handleDrain()
    await noHandlers.conn.handleMessage('x', false)
  })

  test('inbound queue is bounded: a slow handler under a burst closes with 1008', async () => {
    const seen: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let firstSeen!: () => void
    const first = new Promise<void>((resolve) => { firstSeen = resolve })
    const { conn, transport } = fakeConnection({
      async message(_c, data) { seen.push(String(data)); firstSeen(); await gate }
    }, { maxQueuedMessages: 3 })
    await conn.handleOpen()
    const burst = Array.from({ length: 10 }, (_, i) => conn.handleMessage(String(i), false))
    expect(conn.pendingMessages).toBe(3)
    await first
    expect(seen).toHaveLength(1)
    expect(transport.closes).toEqual([[1008, 'Too many pending messages']])
    // The socket closes: what is still queued does not run after `close`
    conn.handleClose(1008, 'Too many pending messages')
    release()
    await Promise.all(burst)
    expect(seen).toEqual(['0'])
    expect(conn.pendingMessages).toBe(0)
    await conn.handleMessage('late', false)
    expect(seen).toEqual(['0'])
  })

  test('a synchronous handler runs right away once open finished, and never before', async () => {
    const seen: string[] = []
    const { conn, transport } = fakeConnection({
      open() { seen.push('open') },
      message(_c, data) { seen.push(String(data)) }
    }, { maxQueuedMessages: 1 })
    const opening = conn.handleOpen()
    const early = conn.handleMessage('early', false)
    expect(seen).toEqual([])
    await Promise.all([opening, early])
    // Processed inline: a burst never fills the queue.
    for (const data of ['a', 'b', 'c']) void conn.handleMessage(data, false)
    expect(seen).toEqual(['open', 'early', 'a', 'b', 'c'])
    expect(conn.pendingMessages).toBe(0)
    expect(transport.closes).toEqual([])
  })

  test('order holds when handlers mix sync and async, even for a message delivered from inside a handler', async () => {
    const seen: string[] = []
    const { conn } = fakeConnection({
      async message(c, data) {
        seen.push(`start:${String(data)}`)
        if (data === 'a') void c.handleMessage('nested', false)
        await new Promise((resolve) => setTimeout(resolve, 1))
        seen.push(`end:${String(data)}`)
      }
    })
    await conn.handleOpen()
    const first = conn.handleMessage('a', false)
    const last = conn.handleMessage('b', false)
    expect(conn.pendingMessages).toBe(3)
    await Promise.all([first, last])
    expect(seen).toEqual(['start:a', 'end:a', 'start:nested', 'end:nested', 'start:b', 'end:b'])
    expect(conn.pendingMessages).toBe(0)
  })

  test.each([
    ['throws', () => { throw new Error('boom') }],
    ['rejects', () => Promise.reject(new Error('boom'))]
  ])('a message handler that %s closes with 1011 and drops the rest', async (_label, fail) => {
    const seen: string[] = []
    const { conn, transport } = fakeConnection({
      message(_c, data) {
        seen.push(String(data))
        return fail()
      },
      error(_c, err) { seen.push(err.message) }
    })
    await conn.handleOpen()
    await Promise.all(['a', 'b'].map((data) => conn.handleMessage(data, false)))
    expect(seen).toEqual(['a', 'boom'])
    expect(transport.closes).toEqual([[1011, 'Internal error']])
    expect(conn.pendingMessages).toBe(0)
  })

  test('inbound queue is bounded in bytes; a message that finds nothing pending always passes', async () => {
    const seen: number[] = []
    let release!: () => void
    let gate = new Promise<void>((resolve) => { release = resolve })
    const { conn, transport } = fakeConnection({
      async message(_c, data) { seen.push((data as string).length); await gate }
    }, { maxQueuedBytes: 10 })
    await conn.handleOpen()
    const large = conn.handleMessage('x'.repeat(50), false)
    release()
    await large
    expect(transport.closes).toEqual([])

    gate = new Promise<void>((resolve) => { release = resolve })
    const burst = [conn.handleMessage('x'.repeat(5), false), conn.handleMessage(new Uint8Array(5), true), conn.handleMessage('é', false, 2), conn.handleMessage('', false)]
    expect(transport.closes).toEqual([[1008, 'Too many pending messages']])
    // The small message after the refused one would break the order: it is dropped too.
    expect(conn.pendingMessages).toBe(2)
    release()
    await Promise.all(burst)
    expect(seen).toEqual([50, 5, 5])
    expect(conn.pendingMessages).toBe(0)
  })

  test('a rejection of the close, error and drain hooks is logged, not left unhandled', async () => {
    const logged: string[] = []
    const fail = (name: string) => () => Promise.reject(new Error(name))
    const conn = new WebSocketConnection({
      transport: new FakeTransport(),
      request: WebSocketTestHelpers.request(),
      params: {},
      data: {},
      route: { drain: fail('drain'), error: fail('error'), close: fail('close') },
      config: DEFAULT_CONFIG,
      hub: new WebSocketHub(),
      logger: { error: (_message, error) => { logged.push((error as Error).message) } }
    })
    conn.handleDrain()
    conn.handleSocketError(new Error('bad frame'))
    conn.handleClose(1006, '')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(logged).toEqual(['drain', 'error', 'close'])
  })

  test('an unsupported schema is refused where the route is declared', () => {
    expect(() => new Method({ path: '/x' }).ws({ schema: { parse: (value: unknown) => value } as never })).toThrow('Unsupported schema')
  })

  test('messages are never delivered after close or after a failed open', async () => {
    const seen: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const failed = fakeConnection({
      async open() { await gate; throw new Error('auth failed') },
      message(_c, data) { seen.push(String(data)) }
    })
    const opening = failed.conn.handleOpen()
    const queued = failed.conn.handleMessage('a', false)
    release()
    await opening
    await queued
    await failed.conn.handleMessage('b', false)
    expect(seen).toEqual([])
    expect(failed.transport.closes).toEqual([[1011, 'Internal error']])

    const closedOrder: string[] = []
    let releaseOpen!: () => void
    const openGate = new Promise<void>((resolve) => { releaseOpen = resolve })
    const closing = fakeConnection({
      async open() { await openGate },
      message(_c, data) { closedOrder.push(`message:${String(data)}`) },
      close() { closedOrder.push('close') }
    })
    const open = closing.conn.handleOpen()
    const pending = closing.conn.handleMessage('x', false)
    closing.conn.handleClose(1000, '')
    releaseOpen()
    await open
    await pending
    expect(closedOrder).toEqual(['close'])
  })

  test('route maxPayload stricter than the plugin is checked per message; schema errors are logged', async () => {
    const debug: unknown[] = []
    const transport = new FakeTransport()
    const conn = new WebSocketConnection({
      transport,
      request: WebSocketTestHelpers.request(),
      params: {},
      data: {},
      route: { maxPayload: 2, schema: echoSchema } as AnyWebSocketRouteOptions,
      config: DEFAULT_CONFIG,
      hub: new WebSocketHub(),
      logger: { error() {}, debug: (_message, details) => { debug.push(details?.issues) } }
    })
    await conn.handleMessage('{}', false, 2)
    expect(transport.closes).toEqual([[1007, 'Invalid message']])
    expect(debug).toMatchObject([[{ path: ['text'], message: 'Required' }]])
    const big = fakeConnection({ maxPayload: 2 })
    await big.conn.handleMessage('abc', false, 3)
    expect(big.transport.closes).toEqual([[1009, 'Message too big']])
  })

  test('closeAll terminates stragglers after the timeout', async () => {
    const hub = WebSocketHub.for({})
    expect(await hub.closeAll()).toBeUndefined()
    const { conn, transport } = fakeConnection({}, {}, hub)
    await conn.handleOpen()
    await hub.closeAll(1001, 'bye', 5)
    expect(transport.closes).toEqual([[1001, 'bye']])
    expect(transport.terminated).toBe(1)
    expect(hub.size).toBe(0)
    expect(WebSocketHub.for(hub)).not.toBe(hub)
  })

  test('Heartbeat start/stop/tick; the interval is unref-ed', () => {
    const heartbeat = new Heartbeat(1000)
    const target = { isAlive: true, pings: 0, terminated: 0, ping() { this.pings++ }, terminate() { this.terminated++ } }
    heartbeat.track(target)
    const timers: Array<ReturnType<typeof setInterval>> = []
    const original = globalThis.setInterval
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      const timer = original(...args)
      timers.push(timer)
      return timer
    }) as typeof setInterval
    try {
      heartbeat.start()
      heartbeat.start()
    } finally {
      globalThis.setInterval = original
    }
    expect(heartbeat.running).toBe(true)
    expect(timers).toHaveLength(1)
    expect(timers[0]!.hasRef()).toBe(false)
    heartbeat.tick()
    expect(target.pings).toBe(1)
    heartbeat.tick()
    expect(target.terminated).toBe(1)
    expect(heartbeat.size).toBe(0)
    heartbeat.untrack(target)
    heartbeat.stop()
    expect(heartbeat.running).toBe(false)
    new Heartbeat(0).start()
  })

  test('WebSocketError and RawResponse: the refusal as HTTP, also on a raw socket', async () => {
    const error = new WebSocketError(418, 'TEAPOT', 'short and stout', { 'X-A': '1' }, { a: 1 })
    const response = error.toResponse(new AsterResponse())
    expect(response.getStatus()).toBe(418)
    const raw = (await RawResponse.serialize(response)).toString()
    const [head, body] = raw.split('\r\n\r\n') as [string, string]
    expect(head).toStartWith('HTTP/1.1 418 I\'m a Teapot\r\nConnection: close\r\n')
    expect(head).toContain(`Content-Length: ${body.length}`)
    expect(head.toLowerCase()).toContain('x-a: 1')
    expect((await RawResponse.serialize(new WebSocketError(599, 'X', 'x').toResponse(new AsterResponse()))).toString()).toStartWith('HTTP/1.1 599 Unknown\r\n')
    const gone = new Duplex({ read() {}, write(_chunk, _encoding, done) { done() } })
    gone.destroy()
    await RawResponse.end(gone, response)
    expect(gone.destroyed).toBe(true)
    expect(error.toJSON()).toMatchObject({ code: 'TEAPOT', details: { a: 1 } })
  })

  test('takeRefusal returns undefined for unknown requests', () => {
    expect(WebSocketUpgrader.takeRefusal({})).toBeUndefined()
  })

  test('WebSocketRouter.match uses app.matchRoute and resolve() maps bad typed params to 400', () => {
    const app = new AsterFlow({ driver: adapters.node as Adapter<Runtime.Node> })
    for (const route of routes()) app.controller(route)
    const request = (pathname: string) => WebSocketTestHelpers.request(pathname)
    const router = new WebSocketRouter(app)
    const req = request('/chat/lobby')
    const dynamic = router.match(req)!
    expect(typeof dynamic.options.open).toBe('function')
    expect(router.resolve(dynamic, req)).toEqual({ room: 'lobby' })
    expect(req.url.getParams()).toEqual({ room: 'lobby' })
    const fixedReq = request('/hybrid')
    expect(router.resolve(router.match(fixedReq)!, fixedReq)).toEqual({})
    expect(router.match(request('/plain'))).toBeUndefined()
    expect(router.match(request('/nope'))).toBeUndefined()
    const bad = request('/n/abc')
    expect(() => router.resolve(router.match(bad)!, bad)).toThrow(WebSocketError)
    try { router.resolve(router.match(bad)!, bad) } catch (err) {
      expect(err).toMatchObject({ status: 400, code: 'WS_INVALID_PARAMS' })
    }
    // Only `ErrorLog` (instanceof, re-exported by the core) becomes 400; the rest
    // bubbles up as an internal failure (the upgrader logs and answers 500)
    const throwing = (value: unknown): WebSocketRouteMatch => ({
      match: Object.create(app.matchRoute('GET', '/n/abc')!, { params: { get() { throw value } } }) as WebSocketCoreMatch,
      options: {}
    })
    const internal = new TypeError('boom')
    expect(() => router.resolve(throwing(internal), bad)).toThrow(internal)
    expect(() => router.resolve(throwing(null), bad)).toThrow()
    const lookalike = { code: 'E', message: 'bad id' }
    let thrown: unknown
    try { router.resolve(throwing(lookalike), bad) } catch (err) { thrown = err }
    expect(thrown).toBe(lookalike)
    expect(() => router.resolve(throwing(new ErrorLog('E_PARAMS', 'bad id', 0, 0)), bad)).toThrow(WebSocketError)
    try { router.resolve(throwing(new ErrorLog('E_PARAMS', 'bad id', 0, 0)), bad) } catch (err) {
      expect(err).toMatchObject({ status: 400, code: 'WS_INVALID_PARAMS', message: 'bad id' })
    }
  })

  test('upgrader start/stop is idempotent and attach/release track one upgrader per app', () => {
    const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
    Reflect.apply(app.listen, app, [{}])
    const upgrader = new WebSocketUpgrader(app, { ...DEFAULT_CONFIG, heartbeatInterval: 0 }, new WebSocketHub())
    upgrader.start()
    upgrader.start()
    expect(upgrader.running).toBe(true)
    upgrader.stop()
    upgrader.stop()
    expect(upgrader.running).toBe(false)

    const attached = WebSocketUpgrader.attach(app, { ...DEFAULT_CONFIG, heartbeatInterval: 0 }, new WebSocketHub())
    expect(WebSocketUpgrader.for(app)).toBe(attached)
    const replaced = WebSocketUpgrader.attach(app, { ...DEFAULT_CONFIG, heartbeatInterval: 0 }, new WebSocketHub())
    expect(attached.running).toBe(false)
    WebSocketUpgrader.release(app)
    expect(replaced.running).toBe(false)
    expect(WebSocketUpgrader.for(app)).toBeUndefined()
  })

  test('an upgrade whose hook resolves after stop() is rejected with 503 and opens nothing', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let entered!: () => void
    const hookEntered = new Promise<void>((resolve) => { entered = resolve })
    const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
      .use(websocketPlugin, { heartbeatInterval: 0 })
      .controller(new Method({ path: '/pending' }).ws({ async upgrade() { entered(); await gate; return {} } }))
    Reflect.apply(app.listen, app, [{}])
    const hub = new WebSocketHub()
    const upgrader = new WebSocketUpgrader(app, { ...DEFAULT_CONFIG, heartbeatInterval: 0 }, hub)
    upgrader.start()

    let written = ''
    const socket = new Duplex({ read() {}, write(chunk: Buffer, _enc, done) { written += chunk.toString(); done() } })
    const headers = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': KEY, host: 'localhost' }
    const raw = new IncomingMessage(new Socket())
    raw.httpVersion = '1.1'
    const request = WebSocketTestHelpers.nodeRequest(raw, '/pending', headers)
    const handled = upgrader.handle({ runtime: Runtime.Node, request, raw, socket, head: Buffer.alloc(0), server: new HttpServerClass() })
    await hookEntered
    upgrader.stop()
    release()
    expect(await handled).toBe(true)
    await new Promise<void>((resolve) => socket.once('close', resolve))
    expect(written).toStartWith('HTTP/1.1 503')
    expect(written).toContain('"code":"WS_SHUTTING_DOWN"')
    expect(hub.size).toBe(0)
  })

  test('a client reset while the Node rejection is written destroys the socket without throwing', async () => {
    const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
      .use(websocketPlugin, { heartbeatInterval: 0 })
      .controller(new Method({ path: '/reset' }).ws({}))
    Reflect.apply(app.listen, app, [{}])
    const upgrader = new WebSocketUpgrader(app, { ...DEFAULT_CONFIG, heartbeatInterval: 0 }, new WebSocketHub())
    const rawSocket = new Socket()
    const server = new HttpServerClass()
    // The write fails like an ECONNRESET, synchronously in the callback: the error
    // stays ordered relative to end() and the (explicit) autoDestroy closes the stream
    const socket = new Duplex({ autoDestroy: true, read() {}, write(_chunk: Buffer, _enc, done) { done(Object.assign(new Error('reset'), { code: 'ECONNRESET' })) } })
    // Registered before handle(): the 'close' must not go unseen.
    // (Not `events.once`: it rejects on the 'error' the reset emits on purpose.)
    const closed = new Promise<void>((resolve) => socket.once('close', resolve))
    try {
      upgrader.start()
      const headers = { connection: 'Upgrade', upgrade: 'websocket', host: 'localhost' }
      const raw = new IncomingMessage(rawSocket)
      raw.httpVersion = '1.1'
      const handled = upgrader.handle({ runtime: Runtime.Node, request: WebSocketTestHelpers.nodeRequest(raw, '/reset', headers), raw, socket, head: Buffer.alloc(0), server })
      expect(await handled).toBe(true)
      await closed
      expect(socket.destroyed).toBe(true)
      expect(socket.writableFinished).toBe(false)
    } finally {
      upgrader.stop()
      rawSocket.destroy()
      socket.destroy()
    }
  })
})
