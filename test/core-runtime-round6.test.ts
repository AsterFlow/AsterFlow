import { afterEach, describe, expect, test } from 'bun:test'
import { ErrorLog } from '@asterflow/url-parser'
import express from 'express'
import fastify from 'fastify'
import { EventEmitter } from 'events'
import { mkdtempSync, writeFileSync } from 'fs'
import type { Server as HttpServer, ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { AsterFlow, Logger, RouteMatch, type LogDetails, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter, Runtime, UpgradeContext } from '../packages/adapter/src/types/adapter'
import { ClassRegistry, MixinConflictError } from '../packages/plugin/src/mixin/ClassRegistry'
import { Mixin } from '../packages/plugin/src/mixin/Mixin'
import { DisconnectSignal } from '../packages/request/src/utils/DisconnectSignal'
import { AsterResponse } from '../packages/response/src/controllers/Response'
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
type App = { listen: (...args: never[]) => Promise<void>, close(options?: { force?: boolean }): Promise<void>, driver: AnyAdapter }
const apps: App[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close({ force: true })
})

function makeApp(runtime: RuntimeName, logger: Logger = new MemoryLogger()) {
  return new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger })
}

async function listen(app: unknown, runtime: RuntimeName, server?: unknown): Promise<string> {
  const target = app as App
  apps.push(target)
  if (runtime === 'bun') {
    await Reflect.apply(target.listen, target, [{ port: 0, hostname: '127.0.0.1' }])
    return `http://127.0.0.1:${(target.driver.server as Bun.Server<unknown>).port}`
  }
  if (runtime === 'node') await Reflect.apply(target.listen, target, [{ port: 0, host: '127.0.0.1' }])
  if (runtime === 'express') await Reflect.apply(target.listen, target, [server ?? express(), 0, '127.0.0.1'])
  if (runtime === 'fastify') await Reflect.apply(target.listen, target, [fastify(), { port: 0, host: '127.0.0.1' }, () => {}])
  return `http://127.0.0.1:${((target.driver.server as HttpServer).address() as AddressInfo).port}`
}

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

describe('bun websocket: the handler Bun actually uses', () => {
  test('clearBunWebSocket() while listening keeps upgrading without routing the request again', async () => {
    const logger = new MemoryLogger()
    let routed = 0
    const app = makeApp('bun', logger).controller(new Method({ path: '/socket', methods: ['get'] }).handler(({ response }) => {
      routed++
      return response.status(426).send('no')
    }))
    app.driver.onUpgrade(upgrade)
    app.driver.upgrades.setBunWebSocket({ message(ws, message) { ws.send(`kept:${message}`) } })
    const base = await listen(app, 'bun')
    app.driver.upgrades.clearBunWebSocket()
    expect(await exchange(`${base.replace('http', 'ws')}/socket`, 'a')).toBe('kept:a')
    expect(routed).toBe(0)
    expect(logger.lines.some((line) => line.includes('no Bun websocket handler is registered'))).toBe(false)
  })

  test('clear, set, clear in one listen() cycle warns on each removal', async () => {
    const logger = new MemoryLogger()
    const app = makeApp('bun', logger)
    app.driver.onUpgrade(upgrade)
    app.driver.upgrades.setBunWebSocket({ message(ws, message) { ws.send(`one:${message}`) } })
    const base = await listen(app, 'bun')
    const removals = () => logger.lines.filter((line) => line.includes('was removed while the server is running')).length
    app.driver.upgrades.clearBunWebSocket()
    expect(removals()).toBe(1)
    app.driver.upgrades.setBunWebSocket({ message(ws, message) { ws.send(`two:${message}`) } })
    expect(await exchange(`${base.replace('http', 'ws')}/socket`, 'a')).toBe('two:a')
    app.driver.upgrades.clearBunWebSocket()
    expect(removals()).toBe(2)
  })

  test('a failing server.reload() is logged and keeps the previous handler', async () => {
    const logger = new MemoryLogger()
    const app = makeApp('bun', logger)
    app.driver.onUpgrade(upgrade)
    app.driver.upgrades.setBunWebSocket({ message(ws, message) { ws.send(`one:${message}`) } })
    const base = await listen(app, 'bun')
    const server = app.driver.server as unknown as { reload: unknown }
    const original = server.reload
    server.reload = () => { throw new Error('reload refused') }
    expect(() => app.driver.upgrades.replaceBunWebSocket({ message(ws, message) { ws.send(`two:${message}`) } })).not.toThrow()
    expect(logger.lines.some((line) => line.startsWith('error:Failed to install the new Bun websocket handler'))).toBe(true)

    // Sem logger: vai para o console.
    const errors: unknown[][] = []
    const consoleError = console.error
    console.error = (...args: unknown[]) => { errors.push(args) }
    const driverLogger = app.driver.logger
    app.driver.logger = undefined
    try {
      app.driver.upgrades.replaceBunWebSocket({ message(ws, message) { ws.send(`three:${message}`) } })
    } finally {
      console.error = consoleError
      app.driver.logger = driverLogger
      server.reload = original
    }
    expect(String(errors[0]?.[0])).toContain('Failed to install the new Bun websocket handler')
    expect(await exchange(`${base.replace('http', 'ws')}/socket`, 'b')).toBe('one:b')
  })
})

describe('matchRoute is the single source of params', () => {
  test('match.params deep-equals the params the handler sees; pathname drops the query', async () => {
    const seen: unknown[] = []
    const app = makeApp('node')
      .controller(new Method({ path: '/users/:id.number/:name', methods: ['get'] }).handler(({ response, url }) => {
        seen.push(url.getParams())
        return response.success('ok')
      }))
    const match = app.matchRoute('GET', '/users/7/ana?x=1#f')!
    expect(match.pathname).toBe('/users/7/ana')
    expect(match.target).toBe('/users/7/ana?x=1#f')
    const base = await listen(app, 'node')
    await fetch(`${base}/users/7/ana?x=1`)
    expect(seen[0]).toEqual(match.params)
    expect(app.matchRoute('GET', '/users/7/ana?x=1')?.entry).toBe(match.entry)
  })

  test('matchRoute().params and url throw ErrorLog for a bad typed value', () => {
    const app = makeApp('node').controller(new Method({ path: '/n/:id.number', methods: ['get'] }).handler(({ response }) => response.success('x')))
    expect(() => app.matchRoute('GET', '/n/abc')!.params).toThrow(ErrorLog as never)
    let caught: unknown
    try {
      void app.matchRoute('GET', '/n/abc')!.params
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(ErrorLog)
    expect((caught as ErrorLog).code).toBe('E_CAST_NUMBER')
  })

  test('toErrorLog keeps unrelated values and parses the url-parser format', () => {
    const log = new ErrorLog('E_X', 'm', 1, 2)
    expect(RouteMatch.toErrorLog(log)).toBe(log)
    expect(RouteMatch.toErrorLog('text')).toBe('text')
    const plain = new Error('boom [E_FAKE]: no')
    expect(RouteMatch.toErrorLog(plain)).toBe(plain)
    const noCol = RouteMatch.toErrorLog(new Error('Error [E_PARSE]: bad thing\nmore')) as ErrorLog
    expect(noCol).toBeInstanceOf(ErrorLog)
    expect([noCol.code, noCol.message, noCol.start]).toEqual(['E_PARSE', 'bad thing', 0])
    const withCol = RouteMatch.toErrorLog(new Error('\u001B[31mError [E_CAST_NUMBER] at col 7: Invalid numeric value: "abc".\u001B[0m')) as ErrorLog
    expect([withCol.code, withCol.start, withCol.end]).toEqual(['E_CAST_NUMBER', 7, 7])
  })

  for (const runtime of ['node', 'bun'] as const) {
    test(`${runtime}: a bad typed param answers 400 AST_ERROR`, async () => {
      const app = makeApp(runtime).controller(new Method({ path: '/n/:id.number', methods: ['get'] }).handler(({ response, url }) => response.success(url.getParams())))
      const base = await listen(app, runtime)
      const res = await fetch(`${base}/n/abc`)
      expect(res.status).toBe(400)
      expect(JSON.stringify(await res.json())).toContain('E_CAST_NUMBER')
      expect(await (await fetch(`${base}/n/3`)).json()).toEqual({ id: 3 })
    })
  }
})

describe('appendHeader framing headers and pre-set Set-Cookie', () => {
  test('Content-Length/Transfer-Encoding/Host replace instead of repeating', () => {
    const response = new AsterResponse().appendHeader('Content-Length', '10').appendHeader('content-length', '12').appendHeader('Host', 'a')
    expect(response.getHeaderLines('content-length')).toEqual([])
    expect(response.getHeader('content-length')).toBe('12')
    expect(response.getOutgoing().headers.get('content-length')).toBe('12')
    expect(response.getHeader('host')).toBe('a')
    expect(AsterResponse.FRAMING_HEADERS.has('transfer-encoding')).toBe(true)
  })

  test('toServerResponse keeps Set-Cookie already on the output (string and array)', () => {
    for (const existing of ['pre=1', ['pre=1', 'pre2=2'], undefined]) {
      const written: Array<Record<string, unknown>> = []
      const output = {
        getHeader: () => existing,
        writeHead: (_status: number, headers: Record<string, unknown>) => { written.push(headers) },
        end: () => undefined
      }
      new AsterResponse().appendCookie('sid=a; Path=/a').send('x').toServerResponse(output as unknown as ServerResponse)
      const expected = [...(existing === undefined ? [] : Array.isArray(existing) ? existing : [existing]), 'sid=a; Path=/a']
      expect(written[0]!['set-cookie']).toEqual(expected)
    }
  })

  test('express: res.cookie() from a middleware survives next to appendCookie()', async () => {
    const server = express()
    server.use((_req, res, next) => {
      res.cookie('mw', '1')
      next()
    })
    const app = makeApp('express').controller(new Method({ path: '/c', methods: ['get'] }).handler(({ response }) => response.appendCookie('sid=a; Path=/a').appendCookie('sid=b; Path=/b').send('ok')))
    const base = await listen(app, 'express', server)
    const res = await fetch(`${base}/c`)
    expect(res.headers.getSetCookie()).toEqual(['mw=1; Path=/', 'sid=a; Path=/a', 'sid=b; Path=/b'])
  })
})

describe('sliced BunFile out of range', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-r6-'))
  const file = join(dir, 'data.txt')
  writeFileSync(file, '0123456789')

  test('node: a slice past the end is a clean 500, an in-range or empty one is sent', async () => {
    const app = makeApp('node')
      .controller(new Method({ path: '/past', methods: ['get'] }).handler(({ response }) => response.stream(Bun.file(file).slice(20, 30))))
      .controller(new Method({ path: '/tail', methods: ['get'] }).handler(({ response }) => response.stream(Bun.file(file).slice(5, 50))))
      .controller(new Method({ path: '/end', methods: ['get'] }).handler(({ response }) => response.stream(Bun.file(file).slice(5, 10))))
      .controller(new Method({ path: '/empty', methods: ['get'] }).handler(({ response }) => response.stream(Bun.file(file).slice(3, 3))))
    const base = await listen(app, 'node')
    expect((await fetch(`${base}/past`)).status).toBe(500)
    expect((await fetch(`${base}/tail`)).status).toBe(500)
    expect(await (await fetch(`${base}/end`)).text()).toBe('56789')
    const empty = await fetch(`${base}/empty`)
    expect(empty.status).toBe(200)
    expect(await empty.text()).toBe('')
  })
})

describe('DisconnectSignal edge cases', () => {
  const output = (extra: object = {}) => Object.assign(new EventEmitter(), { destroyed: false, writableFinished: false }, extra)

  test('read late: closed output or destroyed socket aborts at once', () => {
    expect(DisconnectSignal.from(output({ closed: true }) as never).aborted).toBe(true)
    expect(DisconnectSignal.from(output({ socket: { destroyed: true } }) as never).aborted).toBe(true)
    expect(DisconnectSignal.from(output({ socket: null }) as never).aborted).toBe(false)
  })

  test('an incomplete upload aborts on the request close; a complete one does not', () => {
    const out = output()
    const input = Object.assign(new EventEmitter(), { complete: false })
    const signal = DisconnectSignal.from(out as never, input as never)
    input.emit('close')
    expect(signal.aborted).toBe(true)
    const reason = signal.reason
    out.emit('close')
    expect(signal.reason).toBe(reason)

    const done = Object.assign(new EventEmitter(), { complete: true })
    const other = DisconnectSignal.from(output() as never, done as never)
    done.emit('close')
    expect(other.aborted).toBe(false)
  })
})

describe('Mixin once: dedupe by owner, name and target', () => {
  const make = (name: string, once = true) => Mixin.into(AsterResponse, { once, name }).overwrite('getStatus', () => 1 as never)

  test('a mixin recreated with the same owner/name/target registers once', () => {
    const registry = new ClassRegistry()
    registry.register(make('static'), 'static')
    registry.register(make('static'), 'static')
    expect(registry.size).toBe(1)
  })

  test('different owner, different name or a non-once copy still conflict', () => {
    for (const [second, owner] of [[make('static'), 'other'], [make('another'), 'static'], [make('static', false), 'static']] as const) {
      const registry = new ClassRegistry()
      registry.register(make('static'), 'static')
      registry.register(second, owner)
      expect(registry.size).toBe(2)
      expect(() => registry.lock()).toThrow(MixinConflictError)
    }
  })
})
