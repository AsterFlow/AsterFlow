import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, test } from 'bun:test'
import { connect, type AddressInfo } from 'net'
import { AsterFlow, Logger, type LogDetails, type LogLevel, type Adapter, UpgradeRegistry, Runtime, type NodeUpgradeContext, type UpgradeContext } from '../../../core/src/index'
import { Mixin } from '../../../packages/plugin/src/mixin/Mixin'
import { Plugin } from '../../../packages/plugin/src/controllers/Plugin'
import { AsterRequest } from '../../../packages/request/src/controllers/Request'
import { Method } from '../../../packages/router/src/index'
import { on, bunServer, nodeServer } from '../../helpers/runtime'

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

/** Sends a raw upgrade request and returns what the server wrote until it closes or `expect` appears. */
function rawUpgrade(port: number, expect?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write('GET /socket HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: test-protocol\r\n\r\n')
    })
    let data = ''
    socket.on('data', (chunk) => {
      data += chunk.toString()
      if (expect && data.includes(expect)) {
        socket.destroy()
        resolve(data)
      }
    })
    socket.on('close', () => resolve(data))
    socket.on('error', (err) => (err as NodeJS.ErrnoException).code === 'ECONNRESET' ? resolve(data) : reject(err))
  })
}

/** Handler that takes over the upgrade by writing a 101 and an echo with the mixin marker. */
function accept(ctx: NodeUpgradeContext): boolean {
  const tagged = (ctx.request as unknown as { tagged?: () => string }).tagged?.() ?? 'plain'
  ctx.socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: test-protocol\r\n\r\nhello:${tagged}:${ctx.request.getTarget()}:${ctx.runtime}`)
  return true
}

const tagRequests = () => Plugin.create({ name: 'tag' }).mixin(Mixin.into(AsterRequest).add({ tagged() { return 'mixed' } }))

describe('upgrade on node', () => {
  function makeApp(logger = new MemoryLogger()) {
    const app = on(new AsterFlow({ logger }), 'node')
    apps.push(app)
    return app
  }
  const port = (app: { adapter: Adapter }) => (nodeServer(app).address() as AddressInfo).port

  test('a handler registered in beforeInitialize receives the app Request class', async () => {
    const app = makeApp()
      .use(tagRequests())
      .use(Plugin.create({ name: 'ws' }).on('beforeInitialize', ({ instance }) => {
        instance.adapter.onUpgrade((ctx) => accept(ctx as NodeUpgradeContext))
      }))
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    expect(nodeServer(app).listenerCount('upgrade')).toBe(1)
    const reply = await rawUpgrade(port(app), 'hello:')
    expect(reply).toStartWith('HTTP/1.1 101')
    expect(reply).toContain('hello:mixed:/socket:node')
  })

  test('no handler means no upgrade listener; a later registration attaches exactly once', async () => {
    const app = makeApp()
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    const server = nodeServer(app)
    expect(server.listenerCount('upgrade')).toBe(0)

    app.adapter.onUpgrade(() => false)
    app.adapter.onUpgrade((ctx) => accept(ctx as NodeUpgradeContext))
    expect(server.listenerCount('upgrade')).toBe(1)
    expect(await rawUpgrade(port(app), 'hello:')).toContain('hello:plain')
  })

  test('an unclaimed upgrade answers 426 and closes; a failing handler is logged and destroys the socket', async () => {
    const logger = new MemoryLogger()
    const app = makeApp(logger)
    const off = app.adapter.onUpgrade(() => false)
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    const refused = await rawUpgrade(port(app))
    expect(refused).toStartWith('HTTP/1.1 426 Upgrade Required\r\n')
    expect(refused).toContain('Connection: close')

    off()
    app.adapter.onUpgrade(async () => { throw new Error('upgrade failed') })
    expect(await rawUpgrade(port(app))).toBe('')
    expect(logger.lines).toContain('error:Upgrade handler failed (upgrade failed)')
  })

  test('a handler that returns true without answering owns the socket: no 426, no destroy', async () => {
    const app = makeApp()
    app.adapter.onUpgrade((ctx) => {
      const { socket } = ctx as NodeUpgradeContext
      setTimeout(() => socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'), 20)
      return true
    })
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    expect(await rawUpgrade(port(app))).toStartWith('HTTP/1.1 400 Bad Request')
  })

  test('close() detaches the upgrade listener', async () => {
    const app = makeApp()
    app.adapter.onUpgrade(() => true)
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    const server = nodeServer(app)
    await app.close({ force: true })
    expect(server.listenerCount('upgrade')).toBe(0)
  })
})

describe('upgrade on bun', () => {
  function makeApp(logger = new MemoryLogger()) {
    const app = new AsterFlow({ logger })
      .controller(new Method({ path: '/socket' }).handler(({ response }) => response.status(426).send('Upgrade Required')))
    apps.push(app)
    return app
  }
  const wsUrl = (app: { adapter: Adapter }) => `ws://127.0.0.1:${bunServer(app).port}/socket`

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

  test('upgrades.set() + onUpgrade: a real WebSocket client exchanges messages', async () => {
    const seen: string[] = []
    const app = makeApp()
      .use(tagRequests())
      .use(Plugin.create({ name: 'ws' }).on('beforeInitialize', ({ instance }) => {
        instance.adapter.upgrades.set<{ path: string }>({
          message(ws, message) { ws.send(`echo:${message}:${ws.data.path}`) }
        })
        instance.adapter.onUpgrade((ctx) => {
          const { raw, server, request, runtime } = ctx as UpgradeContext<Runtime.Bun>
          seen.push(`${runtime}:${(request as unknown as { tagged(): string }).tagged()}:${(server.port ?? 0) > 0}:${server.requestIP(raw)?.address}`)
          return server.upgrade(raw, { data: { path: request.getTarget() } })
        })
      }))
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    expect(await exchange(wsUrl(app), 'hi')).toBe('echo:hi:/socket')
    expect(seen).toEqual(['bun:mixed:true:127.0.0.1'])
  })

  test('a declined upgrade falls through to normal routing (426)', async () => {
    const app = makeApp()
    app.adapter.upgrades.set({ message() {} })
    app.adapter.onUpgrade(() => false)
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    const sent = await fetch(`http://127.0.0.1:${bunServer(app).port}/socket`, { headers: { upgrade: 'websocket', connection: 'upgrade' } })
    expect(sent.status).toBe(426)
  })

  test('a handler that returns true without upgrading answers the AsterFlow 500 through onFinal', async () => {
    const logger = new MemoryLogger()
    const finals: number[] = []
    const app = makeApp(logger)
    app.adapter.onFinal = (_request, response) => { finals.push(response.getStatus()) }
    app.adapter.upgrades.set({ message() {} })
    app.adapter.onUpgrade(() => true)
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    const sent = await fetch(`http://127.0.0.1:${bunServer(app).port}/socket`, { headers: { upgrade: 'websocket', connection: 'upgrade' } })
    expect(sent.status).toBe(500)
    expect(await sent.json()).toMatchObject({ code: 'INTERNAL_ERROR' })
    expect(logger.lines.some((line) => line.startsWith('error:Upgrade handler failed'))).toBe(true)
    expect(finals).toEqual([500])
  })

  test('a failed server.upgrade() claimed as true also answers 500', async () => {
    const app = makeApp()
    app.adapter.upgrades.set({ message() {} })
    app.adapter.onUpgrade((ctx) => {
      const { raw, server } = ctx as UpgradeContext<Runtime.Bun>
      server.upgrade(raw, { data: undefined })
      return true
    })
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    // No Sec-WebSocket-Key: Bun refuses the handshake.
    const sent = await fetch(`http://127.0.0.1:${bunServer(app).port}/socket`, { headers: { upgrade: 'websocket', connection: 'upgrade' } })
    expect(sent.status).toBe(500)
  })

  test('a websocket handler set after listen() throws', async () => {
    const app = makeApp()
    app.adapter.onUpgrade((ctx) => {
      const { raw, server } = ctx as UpgradeContext<Runtime.Bun>
      return server.upgrade(raw, { data: undefined })
    })
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    expect(() => app.adapter.upgrades.set({ message() {} })).toThrow('before listen()')
  })
})

describe('UpgradeRegistry', () => {
  test('runs handlers in order until one claims the request; unregister is idempotent', async () => {
    const registry = new UpgradeRegistry()
    const calls: string[] = []
    const offA = registry.add(() => { calls.push('a'); return false })
    registry.add(async () => { calls.push('b'); return true })
    registry.add(() => { calls.push('c'); return true })
    let changes = 0
    const stop = registry.onChange(() => changes++)

    expect(registry.size).toBe(3)
    expect(await registry.run({} as never)).toBe(true)
    expect(calls).toEqual(['a', 'b'])

    offA()
    offA()
    expect(registry.size).toBe(2)
    expect(changes).toBe(1)
    stop()
  })

  test('returns false when nobody claims it; a second Bun websocket handler replaces the first', async () => {
    const registry = new UpgradeRegistry()
    expect(await registry.run({} as never)).toBe(false)
    expect(registry.socket).toBeUndefined()
    const handler = { message() {} }
    registry.set(handler)
    expect(registry.socket).toBe(handler)
    const next = { message() {} }
    registry.set(next)
    expect(registry.socket).toBe(next)
    registry.set(undefined)
    expect(registry.socket).toBeUndefined()
  })
})

describe('upgrade socket errors', () => {
  test('are handled from the moment the socket arrives, before any handler answers', async () => {
    const app = on(new AsterFlow({ logger: new MemoryLogger() }), 'node')
    let release: (handled: boolean) => void = () => {}
    app.adapter.onUpgrade(() => new Promise<boolean>((resolve) => { release = resolve }))
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    try {
      const socket = new PassThrough()
      nodeServer(app).emit('upgrade', Object.assign(new PassThrough(), { method: 'GET', url: '/ws', headers: { upgrade: 'websocket' } }), socket, Buffer.alloc(0))
      expect(socket.listenerCount('error')).toBe(1)
      socket.emit('error', new Error('read ECONNRESET'))
      expect(socket.destroyed).toBe(true)
      release(false)
    } finally {
      await app.close({ force: true })
    }
  })
})
