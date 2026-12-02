import { WebSocketTestHelpers } from './websocket-helpers'
import { afterEach, describe, expect, test } from 'bun:test'
import { z } from 'zod'
import { AsterFlow, Logger, type LogDetails, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { Method, RouteInspector } from '../packages/router/src/index'
import { DEFAULT_CONFIG, WebSocketHub, websocketPlugin, type WebSocketConfig } from '../plugins/websocket/src/index'
import { WebSocketConnection } from '../plugins/websocket/src/controllers/WebSocketConnection'
import { BunTransport } from '../plugins/websocket/src/controllers/WebSocketTransport'
import { BunSocketHandler, WebSocketUpgrader } from '../plugins/websocket/src/controllers/WebSocketUpgrader'

const until = WebSocketTestHelpers.until.bind(WebSocketTestHelpers)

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

const apps: Array<{ close(options?: { force?: boolean }): Promise<void> }> = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close({ force: true })
})

/** Global WebSocket client (Bun native) with a message queue. */
class Client {
  readonly messages: string[] = []
  readonly socket: WebSocket
  readonly opened: Promise<void>
  readonly closed: Promise<{ code: number, reason: string }>
  #waiters: Array<() => void> = []

  constructor(url: string, options?: { headers?: Record<string, string>, protocols?: string[] }) {
    this.socket = new WebSocket(url, options)
    this.socket.binaryType = 'arraybuffer'
    this.opened = new Promise((resolve, reject) => {
      this.socket.onopen = () => resolve()
      this.socket.onerror = () => reject(new Error('websocket error'))
    })
    this.closed = new Promise((resolve) => { this.socket.onclose = (event) => resolve({ code: event.code, reason: event.reason }) })
    this.socket.onmessage = (event) => {
      this.messages.push(typeof event.data === 'string' ? event.data : `bin:${[...new Uint8Array(event.data as ArrayBuffer)].join(',')}`)
      for (const wake of this.#waiters.splice(0)) wake()
    }
  }

  async next(count = 1): Promise<string[]> {
    while (this.messages.length < count) await new Promise<void>((resolve) => this.#waiters.push(resolve))
    return this.messages.splice(0, count)
  }
}

function makeApp(config: Partial<WebSocketConfig> = {}) {
  const drained: string[] = []
  const app = new AsterFlow({ driver: adapters.bun, logger: new MemoryLogger() })
    .use(websocketPlugin, config)
    .controller(new Method({ path: '/chat/:room' }).ws({
      schema: z.object({ text: z.string() }),
      upgrade: (request) => request.getHeaders()['x-deny'] ? false : { user: 'bun' },
      open(conn) {
        conn.join(conn.params.room)
        conn.json({ room: conn.params.room, user: conn.data.user, test: conn.request.getHeaders()['x-test'] ?? null })
      },
      message(conn, data) {
        if (data.text === 'room') conn.publish(conn.params.room, 'room-msg', { exceptSelf: true })
        else conn.json({ echo: data.text })
      },
      drain(conn) { drained.push(conn.id) }
    }))
    .controller(new Method({ path: '/raw' }).ws({ message(conn, data) { conn.send(data) } }))
    .controller(new Method({ path: '/origin' }).ws({ origins: ['https://good.example'] }))
    .controller(new Method({ path: '/n/:id.number' }).ws({ open(conn) { conn.json({ id: conn.params.id, type: typeof conn.params.id }) } }))
    .controller(new Method({ path: '/small' }).ws({ maxPayload: 4, message(conn, data) { conn.send(data) } }))
  apps.push(app)
  return { app, drained }
}

const url = (app: { driver: { server?: unknown } }, path: string) => `ws://127.0.0.1:${(app.driver.server as Bun.Server<unknown>).port}${path}`
const http = (app: { driver: { server?: unknown } }, path: string) => url(app, path).replace('ws://', 'http://')

describe('websocket on bun', () => {
  test('open/params/headers, echo, binary, rooms and protocols', async () => {
    const { app } = makeApp({ protocols: ['v1'] })
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    const a = new Client(url(app, '/chat/red'), { headers: { 'x-test': 'yes' } })
    const b = new Client(url(app, '/chat/red'), { protocols: ['v1'] })
    expect(JSON.parse((await a.next())[0]!)).toEqual({ room: 'red', user: 'bun', test: 'yes' })
    await b.next()
    expect(b.socket.protocol).toBe('v1')
    a.socket.send(JSON.stringify({ text: 'hi' }))
    expect(await a.next()).toEqual(['{"echo":"hi"}'])
    a.socket.send(JSON.stringify({ text: 'room' }))
    expect(await b.next()).toEqual(['room-msg'])
    expect(app.websocket.size).toBe(2)

    const rawClient = new Client(url(app, '/raw'))
    await rawClient.opened
    rawClient.socket.send(new Uint8Array([1, 2, 3]))
    rawClient.socket.send('txt')
    expect(await rawClient.next(2)).toEqual(['bin:1,2,3', 'txt'])

    a.socket.send('{bad')
    expect((await a.closed).code).toBe(1007)
    b.socket.close(1000)
    await b.closed
    rawClient.socket.close()
    await rawClient.closed
    await until(() => app.websocket.size === 0, 'all sockets closed')
  })

  test('handshake rejections go through onRequest; plain GET gets 426', async () => {
    const { app } = makeApp()
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    const upgradeHeaders = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' }

    const plain = await fetch(http(app, '/chat/red'))
    expect(plain.status).toBe(426)
    expect(plain.headers.get('upgrade')).toBe('websocket')
    const forbidden = await fetch(http(app, '/origin'), { headers: { ...upgradeHeaders, Origin: 'https://evil.example' } })
    expect(forbidden.status).toBe(403)
    expect(((await forbidden.json()) as { code: string }).code).toBe('WS_ORIGIN_FORBIDDEN')
    expect((await fetch(http(app, '/chat/red'), { headers: { ...upgradeHeaders, 'x-deny': '1' } })).status).toBe(401)
    expect((await fetch(http(app, '/chat/red'), { headers: { ...upgradeHeaders, 'Sec-WebSocket-Version': '8' } })).status).toBe(426)
    expect((await fetch(http(app, '/missing'), { headers: upgradeHeaders })).status).toBe(404)
    expect((await fetch(http(app, '/origin'), { headers: { ...upgradeHeaders, Origin: 'https://good.example' } })).status).not.toBe(403)
  })

  test('origin 403 through the native path and payload limits (route 1009, plugin-wide native limit)', async () => {
    const { app } = makeApp({ maxPayload: 64 })
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    const evil = new Client(url(app, '/origin'), { headers: { Origin: 'https://evil.example' } })
    await expect(evil.opened).rejects.toThrow('websocket error')
    const good = new Client(url(app, '/origin'), { headers: { Origin: 'https://good.example' } })
    await good.opened
    good.socket.close()

    const small = new Client(url(app, '/small'))
    await small.opened
    small.socket.send('ok')
    expect(await small.next()).toEqual(['ok'])
    small.socket.send('too long')
    expect((await small.closed).code).toBe(1009)

    const native = new Client(url(app, '/raw'))
    await native.opened
    native.socket.send('z'.repeat(200))
    // The native limit (`maxPayloadLength`) is enforced by Bun itself, which
    // drops the socket: the client sees 1009 or 1006 depending on the version.
    expect([1006, 1009]).toContain((await native.closed).code)
    await until(() => app.websocket.size === 0, 'all sockets closed')
  })

  test('heartbeat: the Bun handler exposes sendPings/idleTimeout and follows the current upgrader config', async () => {
    const { app } = makeApp({ idleTimeout: 7, maxPayload: 1234 })
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    const handler = app.driver.upgrades.bunWebSocket
    expect(handler).toBeInstanceOf(BunSocketHandler)
    if (!(handler instanceof BunSocketHandler)) throw new Error('expected BunSocketHandler')
    expect([handler.sendPings, handler.idleTimeout, handler.maxPayloadLength, handler.perMessageDeflate]).toEqual([true, 7, 1234, false])

    expect(handler.current.config.idleTimeout).toBe(7)
    const first = new BunSocketHandler(new WebSocketUpgrader(app, { ...DEFAULT_CONFIG, idleTimeout: 2 }, new WebSocketHub()))
    expect(first.idleTimeout).toBe(2)

    // Callbacks without a connection (before `open`) are ignored; with one, forwarded
    const calls: string[] = []
    const empty = WebSocketTestHelpers.bunSocket({ create: () => { throw new Error('unused') } })
    first.message(empty, 'x')
    first.drain(empty)
    first.close(empty, 1000, '')
    const ws = WebSocketTestHelpers.bunSocket({ create: (transport) => new WebSocketConnection({ transport, request: WebSocketTestHelpers.request(), params: {}, data: {}, route: {}, config: DEFAULT_CONFIG, hub: new WebSocketHub() }) })
    const conn = ws.data.create(new BunTransport(ws))
    ws.data.conn = Object.assign(conn, {
      handleDrain: () => { calls.push('drain') },
      handleClose: (code: number) => { calls.push(`close:${code}`) }
    })
    first.drain(ws)
    first.close(ws, 1000, '')
    expect(calls).toEqual(['drain', 'close:1000'])
  })

  test('typed path params: valid id opens with a number; invalid id gets 400 through onRequest', async () => {
    const { app } = makeApp()
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    const client = new Client(url(app, '/n/5'))
    expect(JSON.parse((await client.next())[0]!)).toEqual({ id: 5, type: 'number' })
    client.socket.close()
    await client.closed
    const upgradeHeaders = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' }
    const invalid = await fetch(http(app, '/n/abc'), { headers: upgradeHeaders })
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ code: 'WS_INVALID_PARAMS' })
    await until(() => app.websocket.size === 0, 'all sockets closed')
  })

  test('each app registers its own Bun handler; close clears it and the next listen registers a fresh one', async () => {
    const { app } = makeApp()
    const { app: other } = makeApp()
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    await other.listen({ port: 0, hostname: '127.0.0.1' })
    const firstHandler = app.driver.upgrades.bunWebSocket
    expect(firstHandler).toBeInstanceOf(BunSocketHandler)
    expect(other.driver.upgrades.bunWebSocket).toBeInstanceOf(BunSocketHandler)
    expect(other.driver.upgrades.bunWebSocket).not.toBe(firstHandler)
    const client = new Client(url(app, '/chat/a'))
    await client.next()
    await app.close()
    expect((await client.closed).code).toBe(1001)
    expect(app.driver.upgrades.bunWebSocket).toBeUndefined()
    expect(other.driver.upgrades.bunWebSocket).toBeInstanceOf(BunSocketHandler)

    await app.listen({ port: 0, hostname: '127.0.0.1' })
    expect(app.driver.upgrades.bunWebSocket).toBeInstanceOf(BunSocketHandler)
    expect(app.driver.upgrades.bunWebSocket).not.toBe(firstHandler)
    const again = new Client(url(app, '/chat/b'))
    expect(JSON.parse((await again.next())[0]!).room).toBe('b')
    again.socket.close()
    await again.closed
  })

  test('close does not clear a Bun handler that another party registered after listen', async () => {
    const { app } = makeApp()
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    const foreign = new BunSocketHandler(new WebSocketUpgrader(app, DEFAULT_CONFIG, new WebSocketHub()))
    app.driver.upgrades.replaceBunWebSocket(foreign)
    await app.close()
    expect<unknown>(app.driver.upgrades.bunWebSocket).toBe(foreign)
    app.driver.upgrades.clearBunWebSocket()
  })

  test('drain handler and BunTransport mapping', async () => {
    const { app, drained } = makeApp()
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    const client = new Client(url(app, '/chat/a'))
    await client.next()
    const conn = [...app.websocket.connections()][0]!
    conn.handleDrain()
    expect(drained).toEqual([conn.id])
    expect(conn.bufferedAmount).toBe(0)
    conn.terminate()
    expect((await client.closed).code).toBe(1006)

    const fake = WebSocketTestHelpers.bunSocket({ create: () => { throw new Error('unused') } }, { getBufferedAmount: () => 7, send: () => -1 })
    const transport = new BunTransport(fake)
    expect([transport.readyState, transport.bufferedAmount, transport.send('x')]).toEqual([1, 7, -1])
  })
})

describe('websocket on path-less routes', () => {
  test('fs-style mounted routes upgrade and answer 426 on plain GET', async () => {
    const fsRoute = new Method().type(Method.GET).ws({ open(conn) { conn.json({ params: conn.params }) } })
    RouteInspector.mount(fsRoute, '/fs/:room')
    const plain = new Method().type(Method.GET).ws({ open(conn) { conn.send('mounted') } })
    RouteInspector.mount(plain, '/plain')
    const app = new AsterFlow({ driver: adapters.bun, logger: new MemoryLogger() })
      .use(websocketPlugin)
      .controller(fsRoute)
      .controller(plain)
    apps.push(app)
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    expect(RouteInspector.inspect(fsRoute).extensions.ws).toBeDefined()
    const a = new Client(url(app, '/fs/lobby'))
    await a.opened
    expect(JSON.parse((await a.next())[0]!)).toEqual({ params: { room: 'lobby' } })
    const b = new Client(url(app, '/plain'))
    await b.opened
    expect(await b.next()).toEqual(['mounted'])
    a.socket.close(); b.socket.close()

    for (const path of ['/fs/lobby', '/plain']) {
      const res = await fetch(http(app, path))
      expect(res.status).toBe(426)
      expect(res.headers.get('upgrade')).toBe('websocket')
    }
  })
})
