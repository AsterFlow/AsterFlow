import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { ClassRegistry, Mixin, Plugin } from '../packages/plugin/src/index'
import { AsterRequest, createBunRequest } from '../packages/request/src/index'
import { BodyLimit } from '../packages/request/src/utils/BodyLimit'
import { Method } from '../packages/router/src/index'

class QuietLogger extends Logger {
  override info() {}
  override warn() {}
  override error() {}
}

type App = { listen: (...args: never[]) => Promise<void>, close(options?: { force?: boolean }): Promise<void>, driver: AnyAdapter }
const apps: App[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close({ force: true })
})

type Options = ConstructorParameters<typeof AsterFlow>[0]
async function serve(runtime: 'node' | 'bun', build: (app: AsterFlow) => unknown, options: Options = {}): Promise<string> {
  const base = new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger: new QuietLogger(), ...options })
  const app = (build(base) ?? base) as unknown as App
  apps.push(app)
  if (runtime === 'bun') {
    await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
    return (app.driver.server as unknown as Bun.Server<unknown>).url.origin
  }
  if (runtime === 'node') await Reflect.apply(app.listen, app, [{ port: 0, host: '127.0.0.1' }])
  return `http://127.0.0.1:${((app.driver.server as HttpServer).address() as AddressInfo).port}`
}

const forwarded = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'public.example' }

for (const runtime of ['node', 'bun'] as const) {
  describe(`${runtime}: AsterFlowOptions.trustProxy`, () => {
    const route = new Method({ path: '/origin', methods: ['get'] }).handler(({ request, response }) => {
      const override = request.getHeaders()['x-trust'] ?? null
      return response.success(String(override === null ? request.getOrigin() : request.getOrigin({ trustProxy: override === '1' })))
    })

    test('app option is the getOrigin() default; per-call option wins', async () => {
      const url = await serve(runtime, (app) => app.controller(route), { trustProxy: true })
      expect(await (await fetch(`${url}/origin`, { headers: forwarded })).text()).toBe('https://public.example')
      expect(await (await fetch(`${url}/origin`, { headers: { ...forwarded, 'x-trust': '0' } })).text()).toStartWith('http://127.0.0.1')
    })

    test('without the option the headers are ignored unless the call opts in', async () => {
      const url = await serve(runtime, (app) => app.controller(route))
      expect(await (await fetch(`${url}/origin`, { headers: forwarded })).text()).toStartWith('http://127.0.0.1')
      expect(await (await fetch(`${url}/origin`, { headers: { ...forwarded, 'x-trust': '1' } })).text()).toBe('https://public.example')
    })
  })

  test(`${runtime}: a hook that assigns a removed limit field answers 500 instead of ignoring the limit`, async () => {
    let handled = false
    const url = await serve(runtime, (app) => app
      .use(Plugin.create({ name: 'old-limit' }).on('onRequest', ({ request }) => { Object.assign(request, { maxBodyBytes: 4 }) }))
      .controller(new Method({ path: '/up', methods: ['post'] }).handler(({ response }) => {
        handled = true
        return response.send('ok')
      })))
    const answer = await fetch(`${url}/up`, { method: 'POST', body: '123456789' })
    expect(answer.status).toBe(500)
    expect(await answer.text()).toContain('request.limits = { ...request.limits, maxBodyBytes: value }')
    expect(handled).toBe(false)
  })

  describe(`${runtime}: AsterFlowOptions.body drain settings are per app`, () => {
    test('two apps pass their own drainCap/drainTimeoutMs to BodyLimit.stream', async () => {
      const spy = spyOn(BodyLimit, 'stream')
      try {
        const route = new Method({ path: '/up', methods: ['post'] }).handler(async ({ request, response }) => {
          return response.success(await new Response(request.getBodyStream()).text())
        })
        const a = await serve(runtime, (app) => app.controller(route), { maxBodyBytes: 100, body: { drainCap: 0, drainTimeoutMs: 5 } })
        const b = await serve(runtime, (app) => app.controller(route), { maxBodyBytes: 100, body: { drainCap: 64, drainTimeoutMs: 50 } })
        expect(await (await fetch(`${a}/up`, { method: 'POST', body: 'hi' })).text()).toBe('hi')
        expect(await (await fetch(`${b}/up`, { method: 'POST', body: 'hi' })).text()).toBe('hi')
        const drains = spy.mock.calls.map((call) => call[3])
        expect(drains).toContainEqual({ cap: 0, timeoutMs: 5 })
        expect(drains).toContainEqual({ cap: 64, timeoutMs: 50 })
      } finally {
        spy.mockRestore()
      }
    })
  })
}

describe('Adapter.dispatch gives the app limits to the request', () => {
  const fakeRequest = () => ({ getMethod: () => 'GET', limits: undefined }) as Record<string, unknown>

  test('keeps the values already on the request and merges the others', async () => {
    const driver = Object.create(adapters.node) as AnyAdapter
    Object.assign(driver, { limits: { drainCap: 0, drainTimeoutMs: 10, trustProxy: false }, onRequest: undefined })
    const request = fakeRequest()
    request.limits = { drainCap: 7 }
    await driver.dispatch(request as never, () => undefined)
    expect(request.limits).toEqual({ drainCap: 7, drainTimeoutMs: 10, trustProxy: false, maxBodyBytes: undefined })

    const untouched = fakeRequest()
    const plain = Object.create(adapters.node) as AnyAdapter
    Object.assign(plain, { onRequest: undefined })
    await plain.dispatch(untouched as never, () => undefined)
    expect(untouched.limits).toEqual({ maxBodyBytes: undefined, drainCap: undefined, drainTimeoutMs: undefined, trustProxy: undefined })
  })
})

describe('limits of one app', () => {
  const body = (path: string) => new Request(`http://t${path}`, { method: 'POST', body: '123456789', headers: { 'content-length': '9' } })

  test('a hook changes them for its request only', async () => {
    const app = new AsterFlow({ driver: adapters.bun, maxBodyBytes: 4 })
      .use(Plugin.create({ name: 'raise' }).on('onRequest', ({ request }) => {
        if (request.getPath() === '/raised') request.limits = { ...request.limits, maxBodyBytes: 100 }
      }))
    for (const path of ['/raised', '/plain']) app.controller(new Method({ path, methods: ['post'] }).handler(({ response }) => response.send('ok')))
    const statuses = await Promise.all(['/raised', '/plain', '/raised', '/plain'].map(async (path) => {
      const sent = await app.driver.dispatch(createBunRequest(body(path)), (response) => response)
      return sent?.getStatus()
    }))
    expect(statuses).toEqual([200, 413, 200, 413])
    expect(app.driver.limits.maxBodyBytes).toBe(4)
  })

  test('are shared by reference and frozen', async () => {
    const { driver } = new AsterFlow({ driver: adapters.bun, trustProxy: true })
    const request = createBunRequest(body('/'))
    await driver.dispatch(request, () => undefined)
    expect(request.limits).toBe(driver.limits)
    expect(Object.isFrozen(driver.limits)).toBe(true)
    expect(adapters.bun.limits).toEqual({})
  })
})

test('clone() inherits from the adapter and has its own server state', async () => {
  const { handle, upgrades } = adapters.bun
  const busy = adapters.bun.clone({})
  Object.assign(busy, { handle: { server: {}, stop: async () => {} }, closing: Promise.resolve() })
  const copy = busy.clone({ limits: { maxBodyBytes: 1 } })
  expect([copy.handle, copy.closing, copy.limits]).toEqual([undefined, undefined, { maxBodyBytes: 1 }])
  expect(copy.upgrades).not.toBe(busy.upgrades)
  expect(Object.getPrototypeOf(copy)).toBe(busy)
  expect([adapters.bun.handle, adapters.bun.upgrades]).toEqual([handle, upgrades])
})

describe('limit fields removed from the request', () => {
  const create = (RequestClass: new (raw: never, base: never) => AsterRequest = AsterRequest) => new RequestClass({} as never, { getHeaders: () => ({}) } as never)

  for (const field of ['maxBodyBytes', 'bodyTimeoutMs', 'drainCap', 'drainTimeoutMs', 'trustProxy']) {
    test(`assigning ${field} throws with the new form`, () => {
      const message = `request.${field} was removed. Use request.limits = { ...request.limits, ${field}: value }`
      const request = create()
      expect(() => { Reflect.set(request, field, 1) }).toThrow(new TypeError(message))
      expect(() => request.extend({ [field]: 1 })).toThrow(new TypeError(message))
      expect(request.limits).toBeUndefined()
      expect(Reflect.get(request, field)).toBeUndefined()
      expect(Object.keys(request)).not.toContain(field)
    })
  }

  test('subclasses and classes compiled by mixins throw too, and accept request.limits', () => {
    const classes = new ClassRegistry()
    classes.register(Mixin.into(AsterRequest).add({ hello: () => 'hi' }), 'test')
    for (const RequestClass of [class extends AsterRequest {}, classes.get(AsterRequest)]) {
      const request = create(RequestClass)
      expect(() => Object.assign(request, { trustProxy: true })).toThrow('request.trustProxy was removed')
      request.limits = { ...request.limits, trustProxy: true }
      expect(request.limits).toEqual({ trustProxy: true })
    }
  })
})

describe('AsterRequest precedence', () => {
  const base = (headers: Record<string, string>) => ({
    getHeaders: () => headers,
    getMethod: () => 'GET',
    getTarget: () => '/',
    getBodyStream: () => new ReadableStream<Uint8Array>({ start(c) { c.close() } })
  })

  test('request.limits.trustProxy is the default of getOrigin()', () => {
    const request = new AsterRequest({} as never, base({ host: 'a.test', ...forwarded }) as never)
    request.limits = { trustProxy: true }
    expect(request.getOrigin()).toBe('https://public.example')
    request.limits = { trustProxy: false }
    expect(request.getOrigin()).toBe('http://a.test')
    expect(new AsterRequest({} as never, base({ host: 'a.test', ...forwarded }) as never).getOrigin()).toBe('http://a.test')
  })

  test('the stream gets the drain settings of the request', () => {
    const spy = spyOn(BodyLimit, 'stream')
    try {
      const request = new AsterRequest({} as never, base({ host: 'a.test' }) as never)
      request.limits = { maxBodyBytes: 10, drainCap: 99, drainTimeoutMs: 99 }
      request.getBodyStream()
      expect(spy.mock.calls[0]?.[3]).toEqual({ cap: 99, timeoutMs: 99 })
      expect(new AsterRequest({} as never, base({}) as never).getDrainOptions()).toEqual({ cap: undefined, timeoutMs: undefined })
    } finally {
      spy.mockRestore()
    }
  })
})
