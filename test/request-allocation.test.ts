import { describe, expect, spyOn, test } from 'bun:test'
import { AsterFlow } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { HookRunner, Plugin } from '../packages/plugin/src/index'
import { createBunRequest } from '../packages/request/src/index'
import { AsterResponse, HttpErrorBody, isAsterResponse, OutgoingHeaders } from '../packages/response/src/index'
import { Method, Middleware } from '../packages/router/src/index'
import { Compressor } from '../plugins/compression/src/index'
import { CorsPolicy, type CorsRequestInfo } from '../plugins/cors/src/index'
import { StaticServer } from '../plugins/static/src/controllers/StaticServer'
import { staticPlugin } from '../plugins/static/src/index'

const createApp = () => new AsterFlow({ driver: new Adapter({ runtime: Runtime.Bun, listen: () => {} }) })
const makeRequest = (path = '/x', headers: Record<string, string> = {}) => createBunRequest(new Request(`http://t${path}`, { headers }))

describe('lazy handler url', () => {
  test('a handler that does not read url never parses it; one that does gets request.url', async () => {
    const app = createApp()
      .controller(new Method({ path: '/skip' }).type(Method.GET).handler(({ response }) => response.success('ok')))
      .controller(new Method({ path: '/read' }).type(Method.GET).handler(({ request, response, url }) => response.success(url === request.url)))
    const skipped = makeRequest('/skip')
    Object.defineProperty(skipped, 'url', { get: () => { throw new Error('url was parsed') } })
    expect((await app.driver.onRequest!(skipped, new AsterResponse())).body).toBe('ok')
    expect((await app.driver.onRequest!(makeRequest('/read?a=1'), new AsterResponse())).body).toBe(true)
  })

  test('url is own, enumerable, spreadable and assignable', async () => {
    const request = makeRequest('/a')
    const other = makeRequest('/b').url
    const app = createApp().controller(new Method({ path: '/a' }).type(Method.GET).handler((args) => {
      expect(Object.keys(args)).toEqual(['instance', 'request', 'response', 'schema', 'plugins', 'url'])
      expect<unknown>({ ...args }.url).toBe(request.url)
      Object.assign(args, { url: other })
      expect<unknown>(args.url).toBe(other)
      expect(request.url).not.toBe(other)
      return args.response.success('checked')
    }))
    expect((await app.driver.onRequest!(request, new AsterResponse())).body).toBe('checked')
  })

  test('framework args win over middleware context keys of the same name', async () => {
    const middleware = new Middleware({ name: 'ctx', onRun: ({ next }) => next({ url: 'fake', extra: 7 }) })
    let seen: Record<string, unknown> = {}
    const app = createApp().controller(new Method({ path: '/m' }).type(Method.GET).use([middleware]).handler((args) => {
      seen = { ...args }
      return args.response.success('ok')
    }))
    const request = makeRequest('/m')
    await app.driver.onRequest!(request, new AsterResponse())
    expect(seen.extra).toBe(7)
    expect(seen.url).toBe(request.url)
  })
})

describe('onRequest/onSend loops', () => {
  const app = createApp()
  const createRunner = () => new HookRunner({
    instance: app,
    isResponse: isAsterResponse,
    createErrorResponse: (error) => new AsterResponse().internalServerError(HttpErrorBody.internal(error))
  })

  test('sync and async hooks interleave, each one seeing the previous response', async () => {
    const [first, second] = [new AsterResponse().success('1'), new AsterResponse().success('2')]
    const seen: unknown[] = []
    const runner = createRunner()
    runner.add(Plugin.create({ name: 'chain' })
      .on('onSend', ({ response }) => { seen.push(response) })
      .on('onSend', async () => first)
      .on('onSend', ({ response }) => { seen.push(response); return second })
      .on('onSend', async ({ response }) => { seen.push(response) })
      .on('onSend', ({ response }) => { seen.push(response) })
      .build({ logger: app.logger }))
    const input = { request: makeRequest(), response: new AsterResponse() }
    expect(await runner.run('onSend', input)).toBe(second)
    expect(seen).toEqual([input.response, first, second, second])
    expect(input.response).not.toBe(second)
  })

  test('a sync throw after an async hook, and a rejection, become a 500 that continues', async () => {
    const statuses: unknown[] = []
    const runner = createRunner()
    const failing = Plugin.create({ name: 'fail' })
      .on('onSend', async () => {})
      .on('onSend', () => { throw new Error('sync') })
      .on('onSend', ({ response }) => { statuses.push(response.getStatus()) })
      .on('onSend', async () => { throw new Error('async') })
      .on('onSend', ({ response }) => { statuses.push(response.getStatus()) })
      .build({ logger: app.logger })
    runner.add(failing)
    const error = spyOn(failing.logger, 'error').mockImplementation(() => {})
    expect((await runner.run('onSend', { request: makeRequest(), response: new AsterResponse() })).getStatus()).toBe(500)
    expect(statuses).toEqual([500, 500])
    expect(error).toHaveBeenCalledTimes(2)
    error.mockRestore()
  })

  test('a failure of the error response itself rejects instead of throwing', async () => {
    const runner = new HookRunner({ instance: app, isResponse: isAsterResponse, createErrorResponse: () => { throw new Error('no 500') } })
    const fatal = Plugin.create({ name: 'fatal' }).on('onSend', () => { throw new Error('send') }).build({ logger: app.logger })
    runner.add(fatal)
    const error = spyOn(fatal.logger, 'error').mockImplementation(() => {})
    const pending = runner.run('onSend', { request: makeRequest(), response: new AsterResponse() })
    expect(pending).toBeInstanceOf(Promise)
    await expect(pending).rejects.toThrow('no 500')
    error.mockRestore()
  })

  test('onRequest stops at the first response, sync or after an async hook', async () => {
    const early = new AsterResponse().forbidden('no')
    for (const stop of [() => early, async () => early]) {
      let after = 0
      const runner = createRunner()
      runner.add(Plugin.create({ name: 'stop' })
        .on('onRequest', async () => {})
        .on('onRequest', stop)
        .on('onRequest', () => { after++ })
        .build({ logger: app.logger }))
      expect(await runner.run('onRequest', { request: makeRequest(), response: new AsterResponse() })).toBe(early)
      expect(after).toBe(0)
    }
  })

  test('onSend and onFinal still receive the matched router', async () => {
    const routes: unknown[] = []
    for (const event of ['onSend', 'onFinal'] as const) {
      const single = createApp()
        .use(Plugin.create({ name: event }).on(event, ({ router }) => { routes.push(router?.path) }))
        .controller(new Method({ path: '/r' }).type(Method.GET).handler(({ response }) => response.success('ok')))
      const request = makeRequest('/r')
      const response = await single.driver.onRequest!(request, new AsterResponse())
      await single.driver.onSend!(request, response)
      await single.driver.onFinal!(request, response)
    }
    expect(routes).toEqual(['/r', '/r'])
  })
})

describe('header reads without Headers', () => {
  test('get() matches Headers.get(), before and after the Headers exist', () => {
    const outgoing = new AsterResponse().setHeader('X-Pad', '  a b ').appendHeader('Vary', 'A').appendHeader('vary', 'B').success({}).getOutgoing()
    const read = () => ['x-pad', 'vary', 'content-type', 'missing', 'constructor'].map((name) => OutgoingHeaders.get(outgoing, name))
    const expected = ['a b', 'A, B', 'application/json', null, null]
    expect(read()).toEqual(expected)
    expect(outgoing.headers.get('x-pad')).toBe('a b')
    expect(read()).toEqual(expected)
    outgoing.headers.set('vary', 'C')
    expect(OutgoingHeaders.get(outgoing, 'vary')).toBe('C')
  })

  test('compression is synchronous and builds no Headers for a small body, and still sets Vary', () => {
    const response = new AsterResponse().success({ pong: true })
    const outgoing = response.getOutgoing()
    Object.defineProperty(outgoing, 'headers', { get: () => { throw new Error('Headers was built') } })
    const getOutgoing = spyOn(response, 'getOutgoing').mockReturnValue(outgoing)
    expect(new Compressor().process(makeRequest('/x', { 'accept-encoding': 'gzip' }), response)).toBeUndefined()
    getOutgoing.mockRestore()
    expect(response.getHeader('vary')).toBe('Accept-Encoding')
    expect(response.getHeader('content-encoding')).toBeUndefined()
  })
})

describe('plugin hooks that do not apply', () => {
  test('static: only paths under the prefix reach handle()', async () => {
    const prefixed = new StaticServer({ root: import.meta.dir, prefix: '/assets' })
    expect(['/assets', '/assets/a.txt', '/assetsx', '/asset', '/'].map((path) => prefixed.owns(path))).toEqual([true, true, false, false, false])
    const root = new StaticServer({ root: import.meta.dir })
    expect(['/', '/a', '', '*'].map((path) => root.owns(path))).toEqual([true, true, true, false])

    const app = createApp().use(staticPlugin, { root: import.meta.dir, prefix: '/assets' })
    const handle = spyOn(StaticServer.prototype, 'handle')
    await app.driver.onRequest!(makeRequest('/other'), new AsterResponse())
    expect(handle).not.toHaveBeenCalled()
    await app.driver.onRequest!(makeRequest('/assets/none.txt'), new AsterResponse())
    expect(handle).toHaveBeenCalledTimes(1)
    handle.mockRestore()
  })

  test('cors: inspect() results are frozen and a hand-built copy is not trusted', () => {
    const request = makeRequest('/x', { origin: 'https://evil.test' })
    const info = CorsPolicy.inspect(request)
    expect(Object.isFrozen(info)).toBe(true)
    expect(Object.keys(info)).toEqual(['request', 'headers', 'preflight', 'routeMethod'])
    const policy = new CorsPolicy({ ...CorsPolicy.DEFAULTS, origin: ['https://a.test'] })
    expect(policy.resolve(info)).toEqual({ Vary: 'Origin' })
    // A forged info is inspected as a request: it has no `getHeaders()`.
    const forged: CorsRequestInfo = Object.assign(Object.create(null), info, { headers: { origin: 'https://a.test' } })
    expect(() => policy.resolve(forged)).toThrow(TypeError)
  })
})
