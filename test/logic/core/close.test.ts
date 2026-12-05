import { afterEach, describe, expect, test } from 'bun:test'
import type { Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { AsterFlow, Logger, type LogDetails, type LogLevel, Adapter } from '../../../core/src/index'
import { Mixin } from '../../../packages/plugin/src/mixin/Mixin'
import { Plugin } from '../../../packages/plugin/src/controllers/Plugin'
import { Method } from '../../../packages/router/src/index'
import { on, standalone, nodeServer, type RuntimeName } from '../../helpers/runtime'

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
    .on('beforeClose', ({ instance }) => { events.push(`beforeClose:${instance.adapter.server ? 'up' : 'down'}`) })
    .on('onClose', ({ instance }) => { events.push(`onClose:${instance.adapter.server ? 'up' : 'down'}`) })
}

/** App seen without the concrete runtime (the tests go through both adapters). */
interface LooseApp {
  listen(...args: unknown[]): Promise<void>
  adapter: Adapter
}

interface Target {
  name: string
  runtime: RuntimeName
  /** Boots the app and returns the base URL. */
  listen(app: LooseApp): Promise<string>
}

const httpUrl = (server: HttpServer) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const targets: Target[] = [
  {
    name: 'node',
    runtime: 'node',
    async listen(app) {
      await app.listen({ port: 0, hostname: '127.0.0.1' })
      return httpUrl(app.adapter.server as HttpServer)
    }
  },
  {
    name: 'bun',
    runtime: 'bun',
    async listen(app) {
      await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
      return (app.adapter.server as unknown as Bun.Server<unknown>).url.origin
    }
  }
]

describe.each(targets)('app.close() on $name', (target) => {
  test('beforeClose, server stop and onClose run in order; the port stops answering', async () => {
    const events: string[] = []
    const app = on(new AsterFlow({ logger: new QuietLogger() }), target.runtime).use(closeRecorder(events)).controller(hello()).controller(streamed())
    const url = await target.listen(app as unknown as LooseApp)
    cleanup.push(() => app.close({ force: true }))

    expect(app.adapter.server).toBeDefined()
    expect(await (await fetch(`${url}/hello`)).json()).toEqual({ hello: true })
    const stream = await fetch(`${url}/stream`)
    expect(stream.headers.get('content-type')).toStartWith('text/plain')
    expect(await stream.text()).toBe('streamed-body')

    await app.close({ force: true })
    expect(events).toEqual(['beforeClose:up', 'onClose:down'])
    expect(app.adapter.server).toBeUndefined()
    await expect(fetch(`${url}/hello`)).rejects.toThrow()
  })

  test('listen → close → listen → close stops both servers', async () => {
    const events: string[] = []
    const app = on(new AsterFlow({ logger: new QuietLogger() }), target.runtime).use(closeRecorder(events)).controller(hello())
    cleanup.push(() => app.close({ force: true }))

    const first = await target.listen(app as unknown as LooseApp)
    await app.close({ force: true })
    await expect(fetch(`${first}/hello`)).rejects.toThrow()

    const second = await target.listen(app as unknown as LooseApp)
    expect((await fetch(`${second}/hello`)).status).toBe(200)
    await app.close({ force: true })
    expect(app.adapter.server).toBeUndefined()
    await expect(fetch(`${second}/hello`)).rejects.toThrow()
    expect(events).toEqual(['beforeClose:up', 'onClose:down', 'beforeClose:up', 'onClose:down'])
  })

  test('listen() twice without close() throws and keeps the first server', async () => {
    const app = on(new AsterFlow({ logger: new QuietLogger() }), target.runtime).controller(hello())
    cleanup.push(() => app.close({ force: true }))
    const url = await target.listen(app as unknown as LooseApp)
    const server = app.adapter.server

    await expect(target.listen(app as unknown as LooseApp)).rejects.toThrow('already listening')
    expect(app.adapter.server).toBe(server)
    expect((await fetch(`${url}/hello`)).status).toBe(200)
  })

  test('close() while listen() is still starting stops the server it brings up', async () => {
    let unblock = () => {}
    const gate = new Promise<void>((resolve) => { unblock = resolve })
    const app = on(new AsterFlow({ logger: new QuietLogger() }), target.runtime)
      .use(Plugin.create({ name: 'slow-start' }).on('beforeInitialize', () => gate))
      .controller(hello())
    cleanup.push(() => app.close({ force: true }))

    const listening = target.listen(app as unknown as LooseApp).catch(() => undefined)
    const closing = app.close({ force: true })
    unblock()
    await closing
    await listening
    expect(app.adapter.server).toBeUndefined()
  })
})

describe('app.close() semantics', () => {
  test('before listen(): the hooks still run and the adapter close is a no-op', async () => {
    const events: string[] = []
    const app = on(new AsterFlow({ logger: new QuietLogger() }), 'node').use(closeRecorder(events))
    await app.close()
    expect(events).toEqual(['beforeClose:down', 'onClose:down'])
  })

  test('concurrent calls share one promise; a later call runs the cycle again', async () => {
    const events: string[] = []
    const app = on(new AsterFlow({ logger: new QuietLogger() }), 'node').use(closeRecorder(events))
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    const first = app.close()
    expect(app.close()).toBe(first)
    await first
    const again = app.close()
    expect(again).not.toBe(first)
    await again
    expect(events).toEqual(['beforeClose:up', 'onClose:down', 'beforeClose:down', 'onClose:down'])
  })

  test('a throwing beforeClose still stops the server and rejects close()', async () => {
    const app = on(new AsterFlow({ logger: new QuietLogger() }), 'node')
      .use(Plugin.create({ name: 'bad' }).on('beforeClose', () => { throw new Error('beforeClose failed') }))
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    await expect(app.close()).rejects.toThrow('beforeClose failed')
    expect(app.adapter.server).toBeUndefined()
  })

  test('a close() that failed once can be retried', async () => {
    let calls = 0
    const events: string[] = []
    const app = on(new AsterFlow({ logger: new QuietLogger() }), 'node')
      .use(Plugin.create({ name: 'flaky' }).on('beforeClose', () => {
        calls++
        if (calls === 1) throw new Error('first close failed')
      }))
      .use(closeRecorder(events))
    await app.listen({ port: 0, hostname: '127.0.0.1' })

    await expect(app.close()).rejects.toThrow('first close failed')
    await app.close()
    expect(calls).toBe(2)
    expect(events).toEqual(['beforeClose:up', 'onClose:down', 'beforeClose:down', 'onClose:down'])
  })

  test('close({ force: true }) does not wait for a hanging in-flight request', async () => {
    let release = () => {}
    let entered = () => {}
    const inside = new Promise<void>((resolve) => { entered = resolve })
    const app = on(new AsterFlow({ logger: new QuietLogger() }), 'node')
      .controller(new Method({ path: '/hang' }).handler(({ response }) => new Promise((resolve) => {
        release = () => resolve(response.success({}))
        entered()
      })))
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    const url = httpUrl(nodeServer(app))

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
    const one = on(new AsterFlow({ logger: new QuietLogger() }), 'node').controller(hello())
    const two = on(new AsterFlow({ logger: new QuietLogger() }), 'node').controller(hello())
    await one.listen({ port: 0, hostname: '127.0.0.1' })
    await two.listen({ port: 0, hostname: '127.0.0.1' })
    cleanup.push(() => two.close({ force: true }))

    await one.close({ force: true })
    expect(one.adapter.server).toBeUndefined()
    expect((await fetch(`${httpUrl(nodeServer(two))}/hello`)).status).toBe(200)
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
    const withMixin = on(new AsterFlow({ logger: new QuietLogger() }), 'node').use(traced).controller(hello())
    const without = on(new AsterFlow({ logger: new QuietLogger() }), 'node').controller(hello())
    await withMixin.listen({ port: 0, hostname: '127.0.0.1' })
    await without.listen({ port: 0, hostname: '127.0.0.1' })

    await fetch(`${httpUrl(nodeServer(withMixin))}/hello`)
    await fetch(`${httpUrl(nodeServer(without))}/hello`)
    await without.close({ force: true })
    await withMixin.close({ force: true })
    expect(calls).toEqual(['dispatch', 'close'])
  })

  test('a standalone adapter close() without listen is a no-op', async () => {
    const adapter = standalone('node')
    expect(adapter.server).toBeUndefined()
    await adapter.close()
  })

  test('listen errors reject and leave no handle', async () => {
    const busy = on(new AsterFlow({ logger: new QuietLogger() }), 'node')
    await busy.listen({ port: 0, hostname: '127.0.0.1' })
    cleanup.push(() => busy.close({ force: true }))
    const port = (nodeServer(busy).address() as AddressInfo).port

    const node = on(new AsterFlow({ logger: new QuietLogger() }), 'node')
    await expect(node.listen({ port, hostname: '127.0.0.1' })).rejects.toThrow()
    expect(node.adapter.server).toBeUndefined()
  })
})
