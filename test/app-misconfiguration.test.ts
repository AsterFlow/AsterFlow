import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import { AsterFlow, Logger, type LogDetails, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { createBunRequest, InvalidBodyError } from '../packages/request/src/index'
import { AsterResponse, HttpErrorBody } from '../packages/response/src/index'
import { Plugin } from '../packages/plugin/src/index'
import { Method, RouteInspector, Router } from '../packages/router/src/index'
import { NodeProbe } from './helpers/node-probe'
import { ADAPTER_NAMES, serveApp } from './helpers/serve-app'

class Recorder extends Logger {
  readonly lines: Array<[LogLevel, string, LogDetails | undefined]> = []
  protected override createChild(): this { return this }
  protected override write(level: LogLevel, message: string, details?: LogDetails): void { this.lines.push([level, message, details]) }
}

const create = (options: unknown) => new AsterFlow(options as never)
const call = (target: object, method: string, ...args: unknown[]) => Reflect.apply(Reflect.get(target, method) as () => unknown, target, args)

describe('a body setting that is not a number is refused', () => {
  for (const [value, shown] of [[NaN, 'NaN'], ['1mb', '"1mb"'], [-1, '-1'], [null, 'null']] as const) {
    test(shown, () => {
      expect(() => create({ maxBodyBytes: value })).toThrow(new TypeError(`maxBodyBytes must be a number of bytes (or Infinity), received ${shown}`))
      expect(() => create({ body: { drainCap: value } })).toThrow(`body.drainCap must be a number of bytes (or Infinity), received ${shown}`)
      expect(() => create({ body: { timeoutMs: value } })).toThrow(`body.timeoutMs must be a number of milliseconds (or Infinity), received ${shown}`)
      expect(() => create({ body: { drainTimeoutMs: value } })).toThrow(`body.drainTimeoutMs must be a number of milliseconds (or Infinity), received ${shown}`)
    })
  }

  test('0, Infinity and undefined are accepted', () => {
    for (const value of [0, Infinity, undefined]) create({ maxBodyBytes: value, body: { drainCap: value, timeoutMs: value, drainTimeoutMs: value } })
  })

  test('the limit of one call is checked too', () => {
    const request = createBunRequest(new Request('http://t/', { method: 'POST', body: 'x' }))
    expect(() => request.getBody({ maxBytes: NaN })).toThrow('maxBytes must be a number of bytes (or Infinity), received NaN')
    expect(() => request.getBodyStream({ maxBytes: '1mb' as never })).toThrow('maxBytes must be a number of bytes (or Infinity), received "1mb"')
  })

  test('a deadline above the range of a timer does not expire at once', async () => {
    const { url, close } = await serveApp('node', (app) => app.controller(new Method({ path: '/' }).type('post').handler(({ schema, response }) => response.send({ schema }))), { body: { timeoutMs: 2 ** 32 } })
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        await Bun.sleep(30)
        controller.enqueue(new TextEncoder().encode('late'))
        controller.close()
      }
    })
    const res = await fetch(url, { method: 'POST', body })
    expect([res.status, await res.json()]).toEqual([200, { schema: 'late' }])
    await close()
  })
})

describe('wrong arguments say what to pass', () => {
  const opened: { close(): Promise<void> }[] = []
  afterEach(async () => { await Promise.all(opened.splice(0).map((app) => app.close())) })

  test('driver', () => {
    for (const driver of ['bun', {}]) expect(() => create({ driver })).toThrow('driver must be an adapter, such as adapters.bun')
  })

  test('app.use()', () => {
    for (const plugin of [undefined, {}, express.json()]) expect(() => call(new AsterFlow(), 'use', plugin)).toThrow(new TypeError('app.use() expects a plugin created with Plugin.create()'))
  })

  test('listen() of Express and Fastify', async () => {
    const errors: unknown[] = []
    const onListen = (err: unknown) => { errors.push(err) }
    for (const args of [[{ port: 0 }], [undefined], [{ port: 0 }, onListen]]) {
      await expect(call(new AsterFlow({ driver: adapters.express }), 'listen', ...args)).rejects.toThrow('adapters.express needs your app: app.listen(express(), 3000)')
    }
    expect(errors).toEqual([expect.any(TypeError)])
    for (const args of [[{ port: 0 }], [undefined], [fastify(), 0]]) {
      await expect(call(new AsterFlow({ driver: adapters.fastify }), 'listen', ...args)).rejects.toThrow('app.listen(fastify(), { port: 3000 })')
    }
  })

  test.skipIf(NodeProbe.skip)('adapters.bun on Node', async () => {
    const bundle = NodeProbe.bundle('test/fixtures/node-probes/bun-adapter-on-node.ts')
    expect(await NodeProbe.run<string>(NodeProbe.node!, bundle)).toStartWith('adapters.bun needs the Bun runtime')
  })

  test('a Router without routes', () => {
    expect(() => new AsterFlow().controller(new Router({ path: '/x' }))).toThrow('A Router is a group and this one has no routes')
  })

  test('a route with a handler still needs its plugins, before and after listen()', async () => {
    const ok = ({ response }: { response: AsterResponse }) => response.send('reached')
    const served = RouteInspector.extend(new Method({ path: '/served' }), { servedBy: 'live' }).handler(ok)
    const guarded = RouteInspector.extend(new Method({ path: '/guarded' }), { requiredPlugins: ['known', 'guard'] }).handler(ok)
    const app = new AsterFlow().use(Plugin.create({ name: 'known' })).controller(guarded)
    await expect(app.listen({ port: 0 })).rejects.toThrow('Route GET /guarded uses the plugin "guard", which is not registered: call app.use(...) with it before listen()')

    const running = new AsterFlow()
    opened.push(running)
    await running.listen({ port: 0 })
    expect(() => running.controller(served)).toThrow('Route GET /served uses the plugin "live", which is not registered')
    expect(running.routes.find('GET', '/served')).toBeUndefined()
    running.controller(new Method({ path: '/plain' }).handler(ok))
    expect(running.routes.find('GET', '/plain')).toBeDefined()
  })
})

describe('response status', () => {
  test('only an integer from 200 to 599 is accepted', () => {
    for (const status of [101, 199, 600, 999, 200.5, NaN, '200']) {
      expect(() => new AsterResponse().status(status as never)).toThrow(new RangeError(`The response status must be an integer from 200 to 599, received ${status}`))
      expect(() => new AsterResponse({ code: status as never })).toThrow(RangeError)
    }
    for (const status of [200, 499, 599]) expect(new AsterResponse().status(status).getStatus()).toBe(status)
  })

  test('a wrong one is a 500 on every adapter', async () => {
    for (const name of ADAPTER_NAMES) {
      const { url, close } = await serveApp(name, (app) => app.controller(new Method({ path: '/' }).handler(({ response }) => response.status(999).send('x'))))
      expect((await fetch(url)).status).toBe(500)
      await close()
    }
  })
})

describe('client errors', () => {
  test('a refused parameter is logged at debug level only', async () => {
    const logger = new Recorder()
    const app = new AsterFlow({ driver: adapters.bun, logger }).controller(new Method({ path: '/n/:id.number' }).handler(({ response }) => response.send('ok')))
    const res = await app.driver.dispatch(createBunRequest(new Request('http://t/n/abc')), (response) => response.toResponse())
    expect(res!.status).toBe(400)
    expect(logger.lines).toEqual([['debug', 'Invalid route params', expect.objectContaining({ Path: '/n/abc' })]])
  })

  test('a slow body has a readable error name', () => {
    expect(HttpErrorBody.create(408, 'BODY_TIMEOUT', 'x').error).toBe('REQUEST_TIMEOUT')
  })

  test('a body error thrown by the handler replaces the stream it had prepared; another error with the same code is a 500', async () => {
    let released = false
    const prepared = new ReadableStream<Uint8Array>({ cancel() { released = true } })
    const { url, close } = await serveApp('node', (app) => app
      .controller(new Method({ path: '/body' }).handler(({ response }) => {
        response.stream(prepared)
        throw new InvalidBodyError('bad line 3')
      }))
      .controller(new Method({ path: '/own' }).handler(() => { throw Object.assign(new Error('x'), { code: 'INVALID_BODY' }) })))
    const refused = await fetch(`${url}/body`)
    expect([refused.status, await refused.json()]).toEqual([400, { error: 'BAD_REQUEST', code: 'INVALID_BODY', message: 'bad line 3' }])
    expect(released).toBe(true)
    expect((await fetch(`${url}/own`)).status).toBe(500)
    await close()
  })
})

describe('the reason of a 500', () => {
  const original = process.env.NODE_ENV
  afterEach(() => { process.env.NODE_ENV = original })

  test('is only told when NODE_ENV is development or test', () => {
    const reasonIn = (value: string | undefined) => {
      if (value === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = value
      return HttpErrorBody.internal(new Error('why')).details
    }
    for (const value of ['development', 'test']) expect(reasonIn(value)).toEqual({ reason: 'why' })
    for (const value of [undefined, '', 'production', 'staging']) expect(reasonIn(value)).toBeUndefined()
  })
})

test('a missing Bun.file() is the AsterFlow 500 on every adapter', async () => {
  for (const name of ADAPTER_NAMES) {
    const { url, close } = await serveApp(name, (app) => app.controller(new Method({ path: '/' }).handler(({ response }) => response.stream(Bun.file('/nope/missing')))))
    const res = await fetch(url)
    expect([res.status, await res.json()]).toEqual([500, expect.objectContaining({ code: 'INTERNAL_ERROR' })])
    await close()
  }
})
