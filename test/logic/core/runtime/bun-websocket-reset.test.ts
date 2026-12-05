import { afterEach, describe, expect, test } from 'bun:test'
import { AsterFlow, Logger, type LogLevel } from '../../../../core/src/index'
import type { Adapter } from '../../../../core/src/index'
import { Match, Method } from '../../../../packages/router/src/index'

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

type App = { listen: (...args: never[]) => Promise<void>, close(options?: { force?: boolean }): Promise<void>, adapter: Adapter }
const apps: App[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close({ force: true })
})

describe('Match.parse()', () => {
  test('returns the parsed params', () => {
    const app = new AsterFlow({ logger: new MemoryLogger() })
      .controller(new Method({ path: '/n/:id.number', type: ['get'] }).handler(({ response }) => response.success('ok')))
    const match = app.routes.match('GET', '/n/7')
    expect(match).toBeInstanceOf(Match)
    expect(match?.parse()).toEqual({ id: 7 })
  })
})
