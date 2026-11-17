import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import type { Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { AsterRequest, BodyLimit } from '../packages/request/src/index'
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

// Fastify sem parsers: o corpo chega cru ao AsterFlow (caminho de streaming/`ParsedBody`).
function rawFastify() {
  const instance = fastify()
  instance.removeAllContentTypeParsers()
  instance.addContentTypeParser('*', (_request, _payload, done) => done(null))
  return instance
}

type Options = ConstructorParameters<typeof AsterFlow>[0]
async function serve(runtime: 'node' | 'bun' | 'express' | 'fastify', build: (app: AsterFlow) => unknown, options: Options = {}): Promise<string> {
  const base = new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger: new QuietLogger(), ...options })
  const app = (build(base) ?? base) as unknown as App
  apps.push(app)
  if (runtime === 'bun') {
    await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
    return (app.driver.server as unknown as Bun.Server<unknown>).url.origin
  }
  if (runtime === 'node') await Reflect.apply(app.listen, app, [{ port: 0, host: '127.0.0.1' }])
  if (runtime === 'express') await Reflect.apply(app.listen, app, [express(), 0, '127.0.0.1'])
  if (runtime === 'fastify') await Reflect.apply(app.listen, app, [rawFastify(), { port: 0, host: '127.0.0.1' }, () => {}])
  return `http://127.0.0.1:${((app.driver.server as HttpServer).address() as AddressInfo).port}`
}

const forwarded = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'public.example' }

for (const runtime of ['node', 'bun', 'express', 'fastify'] as const) {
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

describe('Adapter.dispatch copies app settings to the request', () => {
  const fakeRequest = () => ({ getMethod: () => 'GET', maxBodyBytes: undefined, drainCap: undefined, drainTimeoutMs: undefined, trustProxy: undefined }) as Record<string, unknown>

  test('copies only defined values and keeps values already on the request', async () => {
    const driver = Object.create(adapters.node) as AnyAdapter
    Object.assign(driver, { drainCap: 0, drainTimeoutMs: 10, trustProxy: false, onRequest: undefined })
    const request = fakeRequest()
    request.drainCap = 7
    await driver.dispatch(request as never, () => undefined)
    expect(request).toMatchObject({ drainCap: 7, drainTimeoutMs: 10, trustProxy: false, maxBodyBytes: undefined })

    const untouched = fakeRequest()
    const plain = Object.create(adapters.node) as AnyAdapter
    Object.assign(plain, { onRequest: undefined })
    await plain.dispatch(untouched as never, () => undefined)
    expect(untouched).toMatchObject({ maxBodyBytes: undefined, drainCap: undefined, drainTimeoutMs: undefined, trustProxy: undefined })
  })
})

describe('AsterRequest precedence', () => {
  const base = (headers: Record<string, string>) => ({
    getHeaders: () => headers,
    getMethod: () => 'GET',
    getPathname: () => '/',
    getBodyStream: () => new ReadableStream<Uint8Array>({ start(c) { c.close() } })
  })

  test('subclass static trustProxy is the last default; instance value overrides it', () => {
    class Trusting extends AsterRequest { static override trustProxy = true }
    const request = new Trusting({} as never, base({ host: 'a.test', ...forwarded }) as never)
    expect(request.getOrigin()).toBe('https://public.example')
    request.trustProxy = false
    expect(request.getOrigin()).toBe('http://a.test')
    expect(new AsterRequest({} as never, base({ host: 'a.test', ...forwarded }) as never).getOrigin()).toBe('http://a.test')
  })

  test('app drain settings win over the subclass static; the static is the fallback', () => {
    class Draining extends AsterRequest { static override drainCap = 1; static override drainTimeoutMs = 2 }
    const spy = spyOn(BodyLimit, 'stream')
    try {
      const request = new Draining({} as never, base({ host: 'a.test' }) as never)
      Object.assign(request, { maxBodyBytes: 10, drainCap: 99, drainTimeoutMs: 99 })
      request.getBodyStream()
      expect(spy.mock.calls[0]?.[3]).toEqual({ cap: 99, timeoutMs: 99 })
      const fallback = new Draining({} as never, base({ host: 'a.test' }) as never)
      fallback.maxBodyBytes = 10
      expect(fallback.getDrainOptions()).toEqual({ cap: 1, timeoutMs: 2 })
      expect(new AsterRequest({} as never, base({}) as never).getDrainOptions()).toEqual({ cap: undefined, timeoutMs: undefined })
    } finally {
      spy.mockRestore()
    }
  })
})
