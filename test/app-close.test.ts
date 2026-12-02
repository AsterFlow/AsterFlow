import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import type { Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { AsterFlow, Logger, type LogDetails, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { Adapter } from '../packages/adapter/src/controllers/Adapter'
import { Runtime, type AnyAdapter } from '../packages/adapter/src/types/adapter'
import { Mixin } from '../packages/plugin/src/mixin/Mixin'
import { Plugin } from '../packages/plugin/src/controllers/Plugin'
import { Method } from '../packages/router/src/index'

class QuietLogger extends Logger {
  readonly lines: string[] = []

  protected override write(level: LogLevel, message: string, details?: LogDetails): void {
    this.lines.push(`${level}:${message}:${JSON.stringify(details ?? {})}`)
  }
}

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn()
})

const hello = () => new Method({ path: '/hello' }).handler(({ response }) => response.success({ hello: true }))
async function* parts() {
  yield 'streamed-'
  yield new TextEncoder().encode('body')
}
const streamed = () => new Method({ path: '/stream' }).handler(({ response }) => response.stream(parts(), { contentType: 'text/plain' }))

/**
 * Plugin that records the close-cycle order and whether the server still existed.
 *
 * @param events - Sink for the recorded events.
 * @returns The recorder plugin.
 */
function closeRecorder(events: string[]) {
  return Plugin.create({ name: 'close-recorder' })
    .on('beforeClose', ({ instance }) => { events.push(`beforeClose:${instance.driver.server ? 'up' : 'down'}`) })
    .on('onClose', ({ instance }) => { events.push(`onClose:${instance.driver.server ? 'up' : 'down'}`) })
}

/** App seen without the concrete runtime (the tests go through the four adapters). */
interface LooseApp {
  listen(...args: unknown[]): Promise<void>
  driver: Adapter<Runtime.Node>
}

interface Target {
  name: string
  driver: AnyAdapter
  /** Boots the app and returns the base URL. */
  listen(app: LooseApp): Promise<string>
}

const httpUrl = (server: HttpServer) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const targets: Target[] = [
  {
    name: 'node',
    driver: adapters.node,
    async listen(app) {
      await app.listen({ port: 0, host: '127.0.0.1' })
      return httpUrl(app.driver.server as HttpServer)
    }
  },
  {
    name: 'express',
    driver: adapters.express,
    async listen(app) {
      await Reflect.apply(app.listen, app, [express(), 0, '127.0.0.1'])
      return httpUrl(app.driver.server as HttpServer)
    }
  },
  {
    name: 'fastify',
    driver: adapters.fastify,
    async listen(app) {
      await Reflect.apply(app.listen, app, [fastify(), { port: 0, host: '127.0.0.1' }, () => {}])
      return httpUrl(app.driver.server as HttpServer)
    }
  },
  {
    name: 'bun',
    driver: adapters.bun,
    async listen(app) {
      await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
      return (app.driver.server as unknown as Bun.Server<unknown>).url.origin
    }
  }
]

describe.each(targets)('app.close() on $name', (target) => {
  test('beforeClose, server stop and onClose run in order; the port stops answering', async () => {
    const events: string[] = []
    const app = new AsterFlow({ driver: target.driver as Adapter<Runtime.Node>, logger: new QuietLogger() }).use(closeRecorder(events)).controller(hello()).controller(streamed())
    const url = await target.listen(app as unknown as LooseApp)
    cleanup.push(() => app.close({ force: true }))

    expect(app.driver.server).toBeDefined()
    expect(await (await fetch(`${url}/hello`)).json()).toEqual({ hello: true })
    const stream = await fetch(`${url}/stream`)
    expect(stream.headers.get('content-type')).toStartWith('text/plain')
    expect(await stream.text()).toBe('streamed-body')

    await app.close({ force: true })
    expect(events).toEqual(['beforeClose:up', 'onClose:down'])
    expect(app.driver.server).toBeUndefined()
    await expect(fetch(`${url}/hello`)).rejects.toThrow()
  })

  test('listen → close → listen → close stops both servers', async () => {
    const events: string[] = []
    const app = new AsterFlow({ driver: target.driver as Adapter<Runtime.Node>, logger: new QuietLogger() }).use(closeRecorder(events)).controller(hello())
    cleanup.push(() => app.close({ force: true }))

    const first = await target.listen(app as unknown as LooseApp)
    await app.close({ force: true })
    await expect(fetch(`${first}/hello`)).rejects.toThrow()

    const second = await target.listen(app as unknown as LooseApp)
    expect((await fetch(`${second}/hello`)).status).toBe(200)
    await app.close({ force: true })
    expect(app.driver.server).toBeUndefined()
    await expect(fetch(`${second}/hello`)).rejects.toThrow()
    expect(events).toEqual(['beforeClose:up', 'onClose:down', 'beforeClose:up', 'onClose:down'])
  })

  test('listen() twice without close() throws and keeps the first server', async () => {
    const app = new AsterFlow({ driver: target.driver as Adapter<Runtime.Node>, logger: new QuietLogger() }).controller(hello())
    cleanup.push(() => app.close({ force: true }))
    const url = await target.listen(app as unknown as LooseApp)
    const server = app.driver.server

    await expect(target.listen(app as unknown as LooseApp)).rejects.toThrow('already listening')
    expect(app.driver.server).toBe(server)
    expect((await fetch(`${url}/hello`)).status).toBe(200)
  })

  test('close() while listen() is still starting stops the server it brings up', async () => {
    let unblock = () => {}
    const gate = new Promise<void>((resolve) => { unblock = resolve })
    const app = new AsterFlow({ driver: target.driver as Adapter<Runtime.Node>, logger: new QuietLogger() })
      .use(Plugin.create({ name: 'slow-start' }).on('beforeInitialize', () => gate))
      .controller(hello())
    cleanup.push(() => app.close({ force: true }))

    const listening = target.listen(app as unknown as LooseApp).catch(() => undefined)
    const closing = app.close({ force: true })
    unblock()
    await closing
    await listening
    expect(app.driver.server).toBeUndefined()
  })
})

describe('app.close() semantics', () => {
  test('before listen(): the hooks still run and the driver close is a no-op', async () => {
    const events: string[] = []
    const app = new AsterFlow({ logger: new QuietLogger() }).use(closeRecorder(events))
    await app.close()
    expect(events).toEqual(['beforeClose:down', 'onClose:down'])
  })

  test('concurrent calls share one promise; a later call runs the cycle again', async () => {
    const events: string[] = []
    const app = new AsterFlow({ logger: new QuietLogger() }).use(closeRecorder(events))
    await app.listen({ port: 0, host: '127.0.0.1' })

    const first = app.close()
    expect(app.close()).toBe(first)
    await first
    const again = app.close()
    expect(again).not.toBe(first)
    await again
    expect(events).toEqual(['beforeClose:up', 'onClose:down', 'beforeClose:down', 'onClose:down'])
  })

  test('a throwing beforeClose still stops the server and rejects close()', async () => {
    const app = new AsterFlow({ logger: new QuietLogger() })
      .use(Plugin.create({ name: 'bad' }).on('beforeClose', () => { throw new Error('beforeClose failed') }))
    await app.listen({ port: 0, host: '127.0.0.1' })

    await expect(app.close()).rejects.toThrow('beforeClose failed')
    expect(app.driver.server).toBeUndefined()
  })

  test('a close() that failed once can be retried', async () => {
    let calls = 0
    const events: string[] = []
    const app = new AsterFlow({ logger: new QuietLogger() })
      .use(Plugin.create({ name: 'flaky' }).on('beforeClose', () => {
        calls++
        if (calls === 1) throw new Error('first close failed')
      }))
      .use(closeRecorder(events))
    await app.listen({ port: 0, host: '127.0.0.1' })

    await expect(app.close()).rejects.toThrow('first close failed')
    await app.close()
    expect(calls).toBe(2)
    expect(events).toEqual(['beforeClose:up', 'onClose:down', 'beforeClose:down', 'onClose:down'])
  })

  test('close({ force: true }) does not wait for a hanging in-flight request', async () => {
    let release = () => {}
    let entered = () => {}
    const inside = new Promise<void>((resolve) => { entered = resolve })
    const app = new AsterFlow({ logger: new QuietLogger() })
      .controller(new Method({ path: '/hang' }).handler(({ response }) => new Promise((resolve) => {
        release = () => resolve(response.success({}))
        entered()
      })))
    await app.listen({ port: 0, host: '127.0.0.1' })
    const url = httpUrl(app.driver.server!)

    const pending = fetch(`${url}/hang`).then(() => undefined, (err: unknown) => err)
    await inside
    // No timer race: if close hangs, the test's own timeout fails.
    await app.close({ force: true })
    const failure = await pending
    expect(failure).toBeInstanceOf(Error)
    // The request was already inside the handler: the connection was dropped, not refused.
    expect((failure as Error & { code?: string }).code).not.toBe('ConnectionRefused')
    release()
  })

  test('closing one app leaves another app on the same singleton running', async () => {
    const one = new AsterFlow({ driver: adapters.node, logger: new QuietLogger() }).controller(hello())
    const two = new AsterFlow({ driver: adapters.node, logger: new QuietLogger() }).controller(hello())
    await one.listen({ port: 0, host: '127.0.0.1' })
    await two.listen({ port: 0, host: '127.0.0.1' })
    cleanup.push(() => two.close({ force: true }))

    await one.close({ force: true })
    expect(one.driver.server).toBeUndefined()
    expect((await fetch(`${httpUrl(two.driver.server!)}/hello`)).status).toBe(200)
  })

  test('Adapter mixins on close() and dispatch() apply only in the app that used them', async () => {
    const calls: string[] = []
    const traced = Plugin.create({ name: 'trace' }).mixin(
      Mixin.into(Adapter)
        .around('close', function (proceed, ...args) {
          calls.push('close')
          return proceed(...args)
        })
        .around('dispatch', function (proceed, ...args) {
          calls.push('dispatch')
          return proceed(...args)
        })
    )
    const withMixin = new AsterFlow({ logger: new QuietLogger() }).use(traced).controller(hello())
    const without = new AsterFlow({ logger: new QuietLogger() }).controller(hello())
    await withMixin.listen({ port: 0, host: '127.0.0.1' })
    await without.listen({ port: 0, host: '127.0.0.1' })

    await fetch(`${httpUrl(withMixin.driver.server!)}/hello`)
    await fetch(`${httpUrl(without.driver.server!)}/hello`)
    await without.close({ force: true })
    await withMixin.close({ force: true })
    expect(calls).toEqual(['dispatch', 'close'])
  })

  test('a standalone adapter close() without listen is a no-op', async () => {
    const adapter = new Adapter({ runtime: Runtime.Node, listen: () => {} })
    expect(adapter.server).toBeUndefined()
    await adapter.close()
  })

  test('listen errors reject, reach the callback and leave no handle', async () => {
    const busy = new AsterFlow({ logger: new QuietLogger() })
    await busy.listen({ port: 0, host: '127.0.0.1' })
    cleanup.push(() => busy.close({ force: true }))
    const port = (busy.driver.server!.address() as AddressInfo).port

    const node = new AsterFlow({ logger: new QuietLogger() })
    const errors: Array<Error | null> = []
    await expect(node.listen({ port, host: '127.0.0.1' }, (err) => errors.push(err))).rejects.toThrow()
    expect(errors[0]).toBeInstanceOf(Error)
    expect(node.driver.server).toBeUndefined()

    const instance = fastify()
    const app = new AsterFlow({ driver: adapters.fastify, logger: new QuietLogger() })
    const reported: Array<Error | null> = []
    await expect(app.listen(instance, { port, host: '127.0.0.1' }, (err) => reported.push(err))).rejects.toThrow()
    expect(reported[0]).toBeInstanceOf(Error)
    expect(app.driver.server).toBeUndefined()
    await instance.close()
  })
})
