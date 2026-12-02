import { afterEach, describe, expect, test } from 'bun:test'
import { Analyze, ErrorLog } from 'url-ast'
import { AsterFlow, Logger, RouteMatch, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter, Runtime, UpgradeContext } from '../packages/adapter/src/types/adapter'
import { Plugin } from '../packages/plugin/src/index'
import { ClassRegistry } from '../packages/plugin/src/mixin/ClassRegistry'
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
  protected override write(level: LogLevel, message: string): void {
    this.lines.push(`${level}:${message}`)
  }
}

type App = { listen: (...args: never[]) => Promise<void>, close(options?: { force?: boolean }): Promise<void>, driver: AnyAdapter }
const apps: App[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close({ force: true })
})

async function listenBun(app: unknown): Promise<string> {
  const target = app as App
  apps.push(target)
  await Reflect.apply(target.listen, target, [{ port: 0, hostname: '127.0.0.1' }])
  return `http://127.0.0.1:${(target.driver.server as Bun.Server<unknown>).port}`
}

const upgrade = (ctx: UpgradeContext<Runtime>) => {
  const { raw: request, server } = ctx as UpgradeContext<Runtime.Bun>
  return server.upgrade(request, { data: undefined })
}

describe('bun: clearBunWebSocket() while listening warns once', () => {
  test('through the logger, then through the console', async () => {
    const logger = new MemoryLogger()
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger })
    app.driver.onUpgrade(upgrade)
    app.driver.upgrades.setBunWebSocket({ message() {} })
    await listenBun(app)
    app.driver.upgrades.clearBunWebSocket()
    app.driver.upgrades.clearBunWebSocket()
    expect(logger.lines.filter((line) => line.startsWith('warn:The Bun websocket handler was removed'))).toHaveLength(1)
  })

  test('without a logger it goes to console.warn', async () => {
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter })
    app.driver.onUpgrade(upgrade)
    app.driver.upgrades.setBunWebSocket({ message() {} })
    await listenBun(app)
    const warnings: unknown[][] = []
    const original = console.warn
    const driverLogger = app.driver.logger
    console.warn = (...args: unknown[]) => { warnings.push(args) }
    app.driver.logger = undefined
    try {
      app.driver.upgrades.clearBunWebSocket()
    } finally {
      console.warn = original
      app.driver.logger = driverLogger
    }
    expect(String(warnings[0]?.[0])).toContain('removed while the server is running')
  })

  test('no warning when nothing was active', async () => {
    const logger = new MemoryLogger()
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger })
    await listenBun(app)
    app.driver.upgrades.clearBunWebSocket()
    expect(logger.lines.some((line) => line.includes('was removed'))).toBe(false)
  })
})

describe('only param parsing errors become 400 AST_ERROR', () => {
  test('a handler error in the url-parser format stays 500', async () => {
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new MemoryLogger() })
      .controller(new Method({ path: '/fail/:id', methods: ['get'] }).handler(() => {
        throw new Error('Error [E_CAST_NUMBER] at col 3: from a library')
      }))
    const base = await listenBun(app)
    expect((await fetch(`${base}/fail/1`)).status).toBe(500)
  })

  test('a bad typed param is still 400', async () => {
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new MemoryLogger() })
      .controller(new Method({ path: '/n/:id.number', methods: ['get'] }).handler(({ response }) => response.success('ok')))
    const base = await listenBun(app)
    const res = await fetch(`${base}/n/abc`)
    expect(res.status).toBe(400)
    expect(JSON.stringify(await res.json())).toContain('AST_ERROR')
  })

  test('the 400 names the parameter that was refused', async () => {
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new MemoryLogger() })
      .controller(new Method({ path: '/p/:id.number', methods: ['get'] }).handler(({ response }) => response.success('ok')))
    const base = await listenBun(app)
    expect(await (await fetch(`${base}/p/x`)).json()).toMatchObject({ code: 'AST_ERROR', details: { code: 'E_CAST_NUMBER', param: 'id' } })
  })

  test('a declared query value is required unless it has ~ or a default', async () => {
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new MemoryLogger() })
      .controller(new Method({ path: '/search?q&~sort&page.number=1', methods: ['get'] }).handler(({ response, url }) => response.success({ ...url.getSearchParams() })))
    const base = await listenBun(app)
    const missing = await fetch(`${base}/search`)
    expect([missing.status, await missing.json()]).toEqual([400, expect.objectContaining({ code: 'AST_ERROR', details: expect.objectContaining({ code: 'E_MISSING_PARAM', param: 'q' }) })])
    expect(await (await fetch(`${base}/search?q=a`)).json()).toEqual({ q: 'a', page: 1 })
  })

  test('a non-ErrorLog failure while parsing params is 500', async () => {
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new MemoryLogger() })
      .controller(new Method({ path: '/p/:id', methods: ['get'] }).handler(({ response }) => response.success('ok')))
    const base = await listenBun(app)
    const descriptor = Object.getOwnPropertyDescriptor(RouteMatch.prototype, 'params')!
    Object.defineProperty(RouteMatch.prototype, 'params', { configurable: true, get() { throw new TypeError('boom') } })
    try {
      expect((await fetch(`${base}/p/1`)).status).toBe(500)
    } finally {
      Object.defineProperty(RouteMatch.prototype, 'params', descriptor)
    }
  })
})

describe('errors of url-ast', () => {
  test('a refused value throws an ErrorLog with the parameter name', () => {
    let thrown: unknown
    try {
      new Analyze('/n/abc').setParser(new Analyze('/n/:id.number')).getParams()
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeDefined()
    expect(thrown).toBeInstanceOf(ErrorLog)
    expect(thrown).toMatchObject({ code: 'E_CAST_NUMBER', param: 'id' })
  })
})

describe('hooks receive the RouteMatch', () => {
  test('match.params deep-equals what the handler sees', async () => {
    const hookParams: unknown[] = []
    let handlerParams: unknown
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new MemoryLogger() })
      .use(Plugin.create({ name: 'peek' })
        .on('onRequest', ({ match }) => { hookParams.push(match?.params) })
        .on('onResponse', ({ match }) => { hookParams.push(match?.params) }))
      .controller(new Method({ path: '/u/:id.number/:name', methods: ['get'] }).handler(({ response, url }) => {
        handlerParams = url.getParams()
        return response.success('ok')
      }))
    const base = await listenBun(app)
    await fetch(`${base}/u/7/ana?x=1`)
    expect(handlerParams).toEqual({ id: 7, name: 'ana' })
    expect(hookParams).toEqual([handlerParams, handlerParams])
    hookParams.length = 0
    await fetch(`${base}/missing`)
    expect(hookParams).toEqual([undefined])
  })
})

describe('ClassRegistry initial state', () => {
  test('a fresh registry is empty and unlocked', () => {
    const registry = new ClassRegistry()
    expect([registry.size, registry.locked]).toEqual([0, false])
  })
})
