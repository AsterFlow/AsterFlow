import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, test } from 'bun:test'
import type { Server as HttpServer } from 'http'
import { connect, type AddressInfo } from 'net'
import { AsterFlow, Logger, type LogDetails, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { UpgradeRegistry } from '../packages/adapter/src/controllers/UpgradeRegistry'
import { Runtime, type NodeUpgradeContext, type UpgradeContext } from '../packages/adapter/src/types/adapter'
import { Mixin } from '../packages/plugin/src/mixin/Mixin'
import { Plugin } from '../packages/plugin/src/controllers/Plugin'
import { AsterRequest } from '../packages/request/src/controllers/Request'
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
  ctx.socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: test-protocol\r\n\r\nhello:${tagged}:${ctx.request.getPathname()}:${ctx.runtime}`)
  return true
}

const tagRequests = () => Plugin.create({ name: 'tag' }).mixin(Mixin.into(AsterRequest).add({ tagged() { return 'mixed' } }))

describe('upgrade on node', () => {
  function makeApp(logger = new MemoryLogger()) {
    const app = new AsterFlow({ driver: adapters.node, logger })
    apps.push(app)
    return app
  }
  const port = (app: { driver: { server?: HttpServer } }) => (app.driver.server!.address() as AddressInfo).port

  test('a handler registered in beforeInitialize receives the app Request class', async () => {
    const app = makeApp()
      .use(tagRequests())
      .use(Plugin.create({ name: 'ws' }).on('beforeInitialize', ({ instance }) => {
        instance.driver.onUpgrade((ctx) => accept(ctx as NodeUpgradeContext))
      }))
    await app.listen({ port: 0, host: '127.0.0.1' })

    expect(app.driver.server!.listenerCount('upgrade')).toBe(1)
    const reply = await rawUpgrade(port(app), 'hello:')
    expect(reply).toStartWith('HTTP/1.1 101')
    expect(reply).toContain('hello:mixed:/socket:node')
  })

  test('no handler means no upgrade listener; a later registration attaches exactly once', async () => {
    const app = makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    const server = app.driver.server!
    expect(server.listenerCount('upgrade')).toBe(0)

    app.driver.onUpgrade(() => false)
    app.driver.onUpgrade((ctx) => accept(ctx))
    expect(server.listenerCount('upgrade')).toBe(1)
    expect(await rawUpgrade(port(app), 'hello:')).toContain('hello:plain')
  })

  test('an unclaimed upgrade answers 426 and closes; a failing handler is logged and destroys the socket', async () => {
    const logger = new MemoryLogger()
    const app = makeApp(logger)
    const off = app.driver.onUpgrade(() => false)
    await app.listen({ port: 0, host: '127.0.0.1' })

    const refused = await rawUpgrade(port(app))
    expect(refused).toStartWith('HTTP/1.1 426 Upgrade Required\r\n')
    expect(refused).toContain('Connection: close')

    off()
    app.driver.onUpgrade(async () => { throw new Error('upgrade failed') })
    expect(await rawUpgrade(port(app))).toBe('')
    expect(logger.lines).toContain('error:Upgrade handler failed (upgrade failed)')
  })

  test('close() detaches the upgrade listener', async () => {
    const app = makeApp()
    app.driver.onUpgrade(() => true)
    await app.listen({ port: 0, host: '127.0.0.1' })
    const server = app.driver.server!
    await app.close({ force: true })
    expect(server.listenerCount('upgrade')).toBe(0)
  })
})

describe('upgrade on bun', () => {
  function makeApp() {
    const app = new AsterFlow({ driver: adapters.bun, logger: new MemoryLogger() })
      .controller(new Method({ path: '/socket' }).handler(({ response }) => response.status(426).send('Upgrade Required')))
    apps.push(app)
    return app
  }
  const wsUrl = (app: { driver: { server?: Bun.Server<unknown> } }) => `ws://127.0.0.1:${app.driver.server!.port}/socket`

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

  test('setBunWebSocket + onUpgrade: a real WebSocket client exchanges messages', async () => {
    const seen: string[] = []
    const app = makeApp()
      .use(tagRequests())
      .use(Plugin.create({ name: 'ws' }).on('beforeInitialize', ({ instance }) => {
        instance.driver.upgrades.setBunWebSocket<{ path: string }>({
          message(ws, message) { ws.send(`echo:${message}:${ws.data.path}`) }
        })
        instance.driver.onUpgrade((ctx) => {
          const { raw, server, request, runtime } = ctx as UpgradeContext<Runtime.Bun>
          seen.push(`${runtime}:${(request as unknown as { tagged(): string }).tagged()}`)
          return server.upgrade(raw, { data: { path: request.getPathname() } })
        })
      }))
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    expect(await exchange(wsUrl(app), 'hi')).toBe('echo:hi:/socket')
    expect(seen).toEqual(['bun:mixed'])
  })

  test('a declined upgrade falls through to normal routing (426)', async () => {
    const app = makeApp()
    app.driver.upgrades.setBunWebSocket({ message() {} })
    app.driver.onUpgrade(() => false)
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    const sent = await fetch(`http://127.0.0.1:${app.driver.server!.port}/socket`, { headers: { upgrade: 'websocket', connection: 'upgrade' } })
    expect(sent.status).toBe(426)
  })

  test('a websocket handler registered after listen() reloads the server', async () => {
    const app = makeApp()
    app.driver.onUpgrade((ctx) => {
      const { raw, server } = ctx as UpgradeContext<Runtime.Bun>
      return server.upgrade(raw, { data: undefined })
    })
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    app.driver.upgrades.setBunWebSocket({ message(ws, message) { ws.send(`late:${message}`) } })

    expect(await exchange(wsUrl(app), 'x')).toBe('late:x')
  })

  test('params.websocket plus setBunWebSocket is a conflict: the callback gets it and listen() rejects', async () => {
    const app = makeApp()
    app.driver.upgrades.setBunWebSocket({ message() {} })
    const errors: Array<Error | null> = []
    await expect(app.listen({ port: 0, hostname: '127.0.0.1', websocket: { message() {} } } as never, (err) => errors.push(err))).rejects.toThrow('use only one')

    expect(errors[0]?.message).toContain('websocket handler was passed to listen()')
    expect(app.driver.server).toBeUndefined()
  })

  test('a late setBunWebSocket never replaces a params.websocket handler', async () => {
    const logger = new MemoryLogger()
    const app = new AsterFlow({ driver: adapters.bun, logger })
    apps.push(app)
    app.driver.onUpgrade((ctx) => {
      const { raw, server } = ctx as UpgradeContext<Runtime.Bun>
      return server.upgrade(raw, { data: undefined })
    })
    await app.listen({ port: 0, hostname: '127.0.0.1', websocket: { message(ws: Bun.ServerWebSocket<unknown>, message: string | Buffer) { ws.send(`first:${message}`) } } } as never)
    app.driver.upgrades.setBunWebSocket({ message(ws, message) { ws.send(`second:${message}`) } })

    expect(logger.lines.some((line) => line.startsWith('error:A websocket handler was registered after listen()'))).toBe(true)
    expect(await exchange(wsUrl(app), 'z')).toBe('first:z')

    const errors: unknown[] = []
    const original = console.error
    console.error = (...args: unknown[]) => { errors.push(args[0]) }
    try {
      const standalone = Object.create(adapters.bun) as typeof adapters.bun
      Object.assign(standalone, { upgrades: new UpgradeRegistry(), handle: undefined, logger: undefined })
      standalone.listen({ port: 0, hostname: '127.0.0.1', websocket: { message() {} } } as never)
      standalone.upgrades.setBunWebSocket({ message() {} })
      expect(String(errors[0])).toContain('already received one')
      await standalone.close({ force: true })
    } finally {
      console.error = original
    }
  })

  test('params.websocket alone is passed to Bun.serve', async () => {
    const app = makeApp()
    app.driver.onUpgrade((ctx) => {
      const { raw, server } = ctx as UpgradeContext<Runtime.Bun>
      return server.upgrade(raw, { data: undefined })
    })
    await app.listen({ port: 0, hostname: '127.0.0.1', websocket: { message(ws: Bun.ServerWebSocket<unknown>, message: string | Buffer) { ws.send(`own:${message}`) } } } as never)
    expect(await exchange(wsUrl(app), 'y')).toBe('own:y')
  })
})

describe('UpgradeRegistry', () => {
  test('runs handlers in order until one claims the request; unregister is idempotent', async () => {
    const registry = new UpgradeRegistry<Runtime.Node>()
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

  test('returns false when nobody claims it and rejects a second Bun websocket handler', async () => {
    const registry = new UpgradeRegistry()
    expect(await registry.run({} as never)).toBe(false)
    expect(registry.bunWebSocket).toBeUndefined()
    const handler = { message() {} }
    registry.setBunWebSocket(handler)
    expect(registry.bunWebSocket).toBe(handler)
    expect(() => registry.setBunWebSocket({ message() {} })).toThrow('already registered')
  })

  test('a standalone adapter falls back to console for upgrade failures', async () => {
    const errors: unknown[] = []
    const original = console.error
    console.error = (...args: unknown[]) => { errors.push(args[0]) }
    try {
      const driver = Object.create(adapters.node) as typeof adapters.node
      Object.assign(driver, { upgrades: new UpgradeRegistry(), handle: undefined, logger: undefined })
      driver.onUpgrade(() => { throw new Error('x') })
      await driver.listen({ port: 0, host: '127.0.0.1' })
      const port = (driver.server!.address() as AddressInfo).port
      expect(await rawUpgrade(port)).toBe('')
      expect(errors).toContain('Upgrade handler failed:')
      await driver.close({ force: true })
    } finally {
      console.error = original
    }
  })
})

describe('upgrade socket errors', () => {
  test('are handled from the moment the socket arrives, before any handler answers', async () => {
    const app = new AsterFlow({ driver: adapters.node, logger: new MemoryLogger() })
    let release: (handled: boolean) => void = () => {}
    app.driver.onUpgrade(() => new Promise<boolean>((resolve) => { release = resolve }))
    await app.listen({ port: 0, host: '127.0.0.1' })
    try {
      const socket = new PassThrough()
      app.driver.server!.emit('upgrade', Object.assign(new PassThrough(), { method: 'GET', url: '/ws', headers: { upgrade: 'websocket' } }), socket, Buffer.alloc(0))
      expect(socket.listenerCount('error')).toBe(1)
      socket.emit('error', new Error('read ECONNRESET'))
      expect(socket.destroyed).toBe(true)
      release(false)
    } finally {
      await app.close({ force: true })
    }
  })
})
