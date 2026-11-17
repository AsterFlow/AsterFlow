import { afterEach, describe, expect, test } from 'bun:test'
import { AsterFlow, Logger, RouteMatch, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter, Runtime, UpgradeContext } from '../packages/adapter/src/types/adapter'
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

const upgrade = (ctx: UpgradeContext<Runtime>) => {
  const { raw: request, server } = ctx as UpgradeContext<Runtime.Bun>
  return server.upgrade(request, { data: undefined })
}

describe('bun: clear, set, clear in the same listen() warns again', () => {
  test('a second warning is logged after a new handler became active', async () => {
    const logger = new MemoryLogger()
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger })
    app.driver.onUpgrade(upgrade)
    app.driver.upgrades.setBunWebSocket({ message() {} })
    apps.push(app as unknown as App)
    await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
    const removed = () => logger.lines.filter((line) => line.startsWith('warn:The Bun websocket handler was removed'))
    app.driver.upgrades.clearBunWebSocket()
    expect(removed()).toHaveLength(1)
    app.driver.upgrades.setBunWebSocket({ message() {} })
    app.driver.upgrades.clearBunWebSocket()
    expect(removed()).toHaveLength(2)
  })
})

describe('RouteMatch.parse()', () => {
  test('returns the parsed params', () => {
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new MemoryLogger() })
      .controller(new Method({ path: '/n/:id.number', methods: ['get'] }).handler(({ response }) => response.success('ok')))
    const match = app.matchRoute('GET', '/n/7')
    expect(match).toBeInstanceOf(RouteMatch)
    expect(match?.parse()).toEqual({ id: 7 })
  })
})
