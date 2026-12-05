import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { Logger } from '../../../core/src/controllers/Logger'

afterEach(() => {
  delete process.env.DEBUG
  mock.restore()
})

function spies() {
  return {
    log: spyOn(console, 'log').mockImplementation(() => {}),
    warn: spyOn(console, 'warn').mockImplementation(() => {}),
    error: spyOn(console, 'error').mockImplementation(() => {}),
    group: spyOn(console, 'group').mockImplementation(() => {}),
    groupEnd: spyOn(console, 'groupEnd').mockImplementation(() => {})
  }
}

describe('isDebugEnabled', () => {
  test('matches DEBUG patterns', () => {
    expect(Logger.isDebugEnabled('asterflow:fs')).toBe(false)
    for (const value of ['true', '1', '*', 'asterflow', 'asterflow:*', 'asterflow:fs', 'other, asterflow:fs']) {
      process.env.DEBUG = value
      expect(Logger.isDebugEnabled('asterflow:fs')).toBe(true)
    }
    process.env.DEBUG = 'asterflow:multipart'
    expect(Logger.isDebugEnabled('asterflow:fs')).toBe(false)
    expect(Logger.isDebugEnabled('asterflow:fsx')).toBe(false)
  })
})

describe('createLogger', () => {
  test('normalizes scopes', () => {
    expect(new Logger().scope).toBe('asterflow')
    expect(new Logger('fs').scope).toBe('asterflow:fs')
    expect(new Logger('asterflow:fs').scope).toBe('asterflow:fs')
    expect(new Logger('fs').child('codegen').scope).toBe('asterflow:fs:codegen')
  })

  test('debug is gated by DEBUG', () => {
    const { log } = spies()
    const scoped = new Logger('multipart')
    scoped.debug('quiet')
    expect(log).not.toHaveBeenCalled()
    expect(scoped.debugEnabled).toBe(false)

    process.env.DEBUG = 'asterflow:multipart'
    scoped.debug('hello', { Files: 1 })
    expect(log).toHaveBeenCalled()
    expect(scoped.debugEnabled).toBe(true)
  })

  test('info/warn/error print with grouped details', () => {
    const { log, warn, error, group, groupEnd } = spies()
    const scoped = new Logger('fs')

    scoped.info('info')
    expect(log).toHaveBeenCalledTimes(1)
    expect(group).not.toHaveBeenCalled()

    scoped.warn('Title', { Key: 'Value', Skip: undefined })
    expect(warn).toHaveBeenCalledTimes(2)
    expect(group).toHaveBeenCalledTimes(1)
    expect(groupEnd).toHaveBeenCalledTimes(1)

    scoped.error('boom', Object.assign(new Error('fail'), { code: 'X' }))
    expect(error.mock.calls.some(([, value]) => value === 'X')).toBe(true)

    error.mockClear()
    scoped.error('plain', 'reason')
    expect(error.mock.calls.some(([, value]) => value === 'reason')).toBe(true)

    error.mockClear()
    scoped.error('no error')
    expect(error).toHaveBeenCalledTimes(1)
  })
})

describe('Logger inheritance', () => {
  class MemoryLogger extends Logger {
    static lines: string[] = []
    protected override print(level: string, line: string): void {
      MemoryLogger.lines.push(`${level} ${line}`)
    }
  }

  test('child keeps the subclass and AsterFlow propagates it', async () => {
    const { AsterFlow } = await import('../../../core/src/index')
    const { Plugin } = await import('../../../packages/plugin/src/index')
    process.env.NO_COLOR = '1'

    const root = new MemoryLogger()
    expect(root.child('x')).toBeInstanceOf(MemoryLogger)

    let pluginScope = ''
    const plugin = Plugin.create({ name: 'demo' }).on('beforeInitialize', ({ logger }) => {
      pluginScope = logger.scope
      logger.warn('hi')
    })
    const app = new AsterFlow({ logger: root }).use(plugin)
    expect(app.logger).toBe(root)
    expect(app.adapter.logger).toBeInstanceOf(MemoryLogger)
    expect((app.adapter.logger as MemoryLogger).scope).toBe('asterflow:adapter')

    // fires only the lifecycle, without starting a server
    const adapter = app.adapter as unknown as { listen: () => void }
    adapter.listen = () => {}
    await Reflect.apply(app.listen, app, [])
    expect(pluginScope).toBe('asterflow:demo')
    expect(MemoryLogger.lines).toContain('warn [asterflow:demo] hi')
    delete process.env.NO_COLOR
  })
})
