import { afterEach, describe, expect, test } from 'bun:test'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { AsterFlow, Logger } from '../../../core/src/index'
import { Plugin } from '../../../packages/plugin/src/index'
import { Method } from '../../../packages/router/src/index'
import { on, type RuntimeName } from '../../helpers/runtime'

class QuietLogger extends Logger {
  protected override write(): void {}
}

const ping = () => new Method({ path: '/ping' }).handler(({ response }) => response.send('pong'))

const CASES = [
  { name: 'node', runtime: 'node', args: (port: number) => [{ port }] },
  { name: 'bun', runtime: 'bun', args: (port: number) => [{ port }] }
] satisfies { name: string, runtime: RuntimeName, args: (port: number) => unknown[] }[]

const start = (app: { listen: (...args: never) => Promise<void> }, args: unknown[]): Promise<void> => Reflect.apply(app.listen, app, args)

let blocker: Server | undefined
afterEach(async () => {
  blocker?.close()
  blocker = undefined
})

describe('listen()', () => {
  for (const { name, runtime, args } of CASES) {
    test(`${name}: rejects when the port is in use and does not run afterInitialize`, async () => {
      blocker = createServer()
      await new Promise<void>((resolve) => blocker!.listen(0, () => resolve()))
      const { port } = blocker.address() as AddressInfo
      let initialized = false
      const app = on(new AsterFlow({ logger: new QuietLogger() }), runtime)
        .use(Plugin.create({ name: 'probe' }).on('afterInitialize', () => { initialized = true }))
        .controller(ping())
      await expect(start(app, args(port))).rejects.toMatchObject({ code: 'EADDRINUSE' })
      expect(initialized).toBe(false)
      expect(app.adapter.server).toBeUndefined()
    })

    test(`${name}: a failing afterInitialize stops the server, and listen() can be retried`, async () => {
      let fail = true
      const app = on(new AsterFlow({ logger: new QuietLogger() }), runtime)
        .use(Plugin.create({ name: 'flaky' }).on('afterInitialize', () => { if (fail) throw new Error('registration failed') }))
        .controller(ping())
      await expect(start(app, args(0))).rejects.toThrow('registration failed')
      expect(app.adapter.server).toBeUndefined()
      fail = false
      await start(app, args(0))
      expect(app.adapter.server).toBeDefined()
      await app.close({ force: true })
    })
  }

  test('a failure to stop the server is logged and the hook error is still the one reported', async () => {
    const errors: string[] = []
    class Recorder extends Logger {
      protected override write(level: string, message: string): void { if (level === 'error') errors.push(message) }
    }
    const app = on(new AsterFlow({ logger: new Recorder() }), 'node')
      .use(Plugin.create({ name: 'flaky' }).on('afterInitialize', () => { throw new Error('registration failed') }))
    const close = app.adapter.close
    app.adapter.close = () => Promise.reject(new Error('stuck'))
    await expect(app.listen({ port: 0 })).rejects.toThrow('registration failed')
    expect(errors).toEqual(['Failed to stop the server after a failed listen()'])
    app.adapter.close = close
    await app.close({ force: true })
  })
})

describe('close()', () => {
  for (const { name, runtime, args } of CASES) {
    test(`${name}: waits for the request in flight and then stops accepting`, async () => {
      let enter: () => void = () => {}
      let release: () => void = () => {}
      const entered = new Promise<void>((resolve) => { enter = resolve })
      const released = new Promise<void>((resolve) => { release = resolve })
      const app = on(new AsterFlow({ logger: new QuietLogger() }), runtime).controller(new Method({ path: '/slow' }).handler(async ({ response }) => {
        enter()
        await released
        return response.send('done')
      }))
      await start(app, args(0))
      const server = app.adapter.server as unknown as { port?: number, address?: () => AddressInfo }
      const port = server.port ?? server.address!().port
      const pending = fetch(`http://localhost:${port}/slow`)
      await entered
      const closing = app.close()
      release()
      const response = await pending
      expect(await response.text()).toBe('done')
      if (name !== 'bun') expect(response.headers.get('connection')).toBe('close')
      await closing
      await expect(fetch(`http://localhost:${port}/slow`)).rejects.toThrow()
    })
  }

  const closing = (beforeClose: () => void, onClose: () => void) =>
    on(new AsterFlow({ logger: new QuietLogger() }), 'node')
      .use(Plugin.create({ name: 'closer' }).on('beforeClose', beforeClose).on('onClose', onClose))

  test('a failing beforeClose does not skip the server stop nor onClose', async () => {
    let closed = 0
    const app = closing(() => { throw new Error('flush') }, () => { closed++ })
    await app.listen({ port: 0 })
    await expect(app.close()).rejects.toThrow('flush')
    expect(closed).toBe(1)
    expect(app.adapter.server).toBeUndefined()
  })

  test('several failures are reported together, in one flat AggregateError', async () => {
    const app = closing(() => { throw new AggregateError([new Error('a'), new Error('b')]) }, () => { throw new Error('c') })
    await app.listen({ port: 0 })
    const failure = await app.close().then(() => undefined, (err: unknown) => err)
    expect(failure).toBeInstanceOf(AggregateError)
    expect((failure as AggregateError).errors.map((err: Error) => err.message)).toEqual(['a', 'b', 'c'])
  })

  test('onClose waits for a server that failed to stop; a later close() runs it', async () => {
    let closed = 0
    const app = closing(() => undefined, () => { closed++ })
    await app.listen({ port: 0 })
    const close = app.adapter.close
    app.adapter.close = () => Promise.reject(new Error('stuck'))
    await expect(app.close()).rejects.toThrow('stuck')
    expect(closed).toBe(0)
    app.adapter.close = close
    await app.close()
    expect(closed).toBe(1)
  })
})
