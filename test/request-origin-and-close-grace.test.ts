import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import type { Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { BodyLimit } from '../packages/request/src/utils/BodyLimit'
import { Method } from '../packages/router/src/index'

class QuietLogger extends Logger {
  override info() {}
  override warn() {}
  override error() {}
}

type App = { listen: (...args: never[]) => Promise<void>, close(): Promise<void>, driver: AnyAdapter }
type Runtime = 'node' | 'bun' | 'express' | 'fastify'
const apps: App[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close()
})

async function serve(runtime: Runtime): Promise<string> {
  const route = new Method({ path: '/o', methods: ['get'] }).handler(({ request, response }) => response.success({
    plain: request.getOrigin() ?? null,
    https: request.getOrigin({ protocol: 'https' }) ?? null,
    proxied: request.getOrigin({ trustProxy: true }) ?? null
  }))
  const app = new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger: new QuietLogger() }).controller(route) as unknown as App
  apps.push(app)
  if (runtime === 'node') await Reflect.apply(app.listen, app, [{ port: 0, host: '127.0.0.1' }])
  if (runtime === 'express') await Reflect.apply(app.listen, app, [express(), 0, '127.0.0.1'])
  if (runtime === 'fastify') await Reflect.apply(app.listen, app, [fastify(), { port: 0, host: '127.0.0.1' }, () => {}])
  if (runtime === 'bun') {
    await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
    return (app.driver.server as unknown as Bun.Server<unknown>).url.origin
  }
  return `http://127.0.0.1:${((app.driver.server as HttpServer).address() as AddressInfo).port}`
}

describe('AsterRequest.getOrigin', () => {
  for (const runtime of ['node', 'bun', 'express', 'fastify'] as const) {
    test(`${runtime}: Host only unless trustProxy`, async () => {
      const url = await serve(runtime)
      const host = new URL(url).host
      const res = await fetch(`${url}/o`, { headers: { 'x-forwarded-proto': 'https, http', 'x-forwarded-host': 'App.Example.com' } })
      expect(await res.json()).toEqual({ plain: `http://${host}`, https: `https://${host}`, proxied: 'https://app.example.com' })
      const fwd = await fetch(`${url}/o`, { headers: { forwarded: 'for=1.2.3.4;proto=https;host="edge.test", proto=http', 'x-forwarded-host': 'ignored.test' } })
      expect(((await fwd.json()) as { proxied: unknown }).proxied).toBe('https://edge.test')
      const bad = await fetch(`${url}/o`, { headers: { 'x-forwarded-proto': 'javascript', 'x-forwarded-host': 'evil.test' } })
      expect(((await bad.json()) as { proxied: unknown }).proxied).toBeNull()
      const injected = await fetch(`${url}/o`, { headers: { 'x-forwarded-host': 'evil.test/path' } })
      expect(((await injected.json()) as { proxied: unknown }).proxied).toBeNull()
    })
  }
})

describe('BodyLimit.drain default path', () => {
  test('cap 0 cancels immediately without arming a timer', async () => {
    let cancelled = 0
    let reads = 0
    const realSetTimeout = globalThis.setTimeout
    let timers = 0
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => { timers++; return realSetTimeout(...args) }) as typeof setTimeout
    try {
      await BodyLimit.drain({ read: async () => { reads++; return { done: true } }, cancel: async () => { cancelled++ } }, { cap: 0 })
      await BodyLimit.drain({ read: async () => ({ done: true }), cancel: async () => { throw new Error('gone') } }, { cap: 0 })
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
    expect({ cancelled, reads, timers }).toEqual({ cancelled: 1, reads: 0, timers: 0 })
  })
})

describe('Bun close({ graceMs })', () => {
  async function bunApp(hang: boolean) {
    const route = new Method({ path: '/h', methods: ['get'] }).handler(async ({ response }) => {
      if (hang) await new Promise((r) => setTimeout(r, 1500))
      return response.success('ok')
    })
    const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new QuietLogger() }).controller(route) as unknown as App & { close(options?: { graceMs?: number }): Promise<void> }
    await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
    return { app, url: (app.driver.server as unknown as Bun.Server<unknown>).url.origin }
  }

  test('forces the remaining connections after the grace period', async () => {
    const { app, url } = await bunApp(true)
    const started = Date.now()
    const pending = fetch(`${url}/h`).then(() => 'response', () => `reset after ${Date.now() - started < 1000 ? 'grace' : 'handler'}`)
    await new Promise((r) => setTimeout(r, 50))
    // Bun closes the socket on force, but stop(true) still waits for the pending handler.
    const closed = app.close({ graceMs: 100 })
    expect(await pending).toBe('reset after grace')
    await closed
  })

  test('a graceful stop that finishes in time does not force', async () => {
    const { app, url } = await bunApp(false)
    expect((await fetch(`${url}/h`)).status).toBe(200)
    await app.close({ graceMs: 1000 })
    expect(app.driver.handle).toBeUndefined()
  })
})
