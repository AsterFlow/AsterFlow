import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters, type AnyAdapter } from '../packages/adapter/src/index'
import { Plugin } from '../packages/plugin/src/index'
import { Method } from '../packages/router/src/index'

class QuietLogger extends Logger {
  protected override write(): void {}
}

const ping = () => new Method({ path: '/ping' }).handler(({ response }) => response.send('pong'))

const CASES = [
  { name: 'node', driver: adapters.node, args: (port: number) => [{ port }] },
  { name: 'bun', driver: adapters.bun, args: (port: number) => [{ port }] },
  { name: 'express', driver: adapters.express, args: (port: number) => [express(), port] },
  { name: 'fastify', driver: adapters.fastify, args: (port: number) => [fastify(), { port, host: '::' }] }
] satisfies { name: string, driver: AnyAdapter, args: (port: number) => unknown[] }[]

const start = (app: { listen: (...args: never) => Promise<void> }, args: unknown[]): Promise<void> => Reflect.apply(app.listen, app, args)

let blocker: Server | undefined
afterEach(async () => {
  blocker?.close()
  blocker = undefined
})

describe('listen()', () => {
  for (const { name, driver, args } of CASES) {
    test(`${name}: rejects when the port is in use and does not run afterInitialize`, async () => {
      blocker = createServer()
      await new Promise<void>((resolve) => blocker!.listen(0, () => resolve()))
      const { port } = blocker.address() as AddressInfo
      let initialized = false
      const app = new AsterFlow({ driver, logger: new QuietLogger() })
        .use(Plugin.create({ name: 'probe' }).on('afterInitialize', () => { initialized = true }))
        .controller(ping())
      const reported: unknown[] = []
      const failure = await start(app, [...args(port), (err: unknown) => { reported.push(err) }]).then(() => undefined, (err: unknown) => err)
      expect(failure).toMatchObject({ code: 'EADDRINUSE' })
      expect(reported).toEqual([failure])
      expect(initialized).toBe(false)
      expect(app.driver.server).toBeUndefined()
      // Without a callback the rejection is the only report.
      await expect(start(app, args(port))).rejects.toMatchObject({ code: 'EADDRINUSE' })
    })

    test(`${name}: a failing afterInitialize stops the server, and listen() can be retried`, async () => {
      let fail = true
      const app = new AsterFlow({ driver, logger: new QuietLogger() })
        .use(Plugin.create({ name: 'flaky' }).on('afterInitialize', () => { if (fail) throw new Error('registration failed') }))
        .controller(ping())
      await expect(start(app, args(0))).rejects.toThrow('registration failed')
      expect(app.driver.server).toBeUndefined()
      fail = false
      await start(app, args(0))
      expect(app.driver.server).toBeDefined()
      await app.close({ force: true })
    })
  }

  for (const { name, driver, args } of CASES.filter(({ name }) => name === 'bun' || name === 'fastify')) {
    test(`${name}: a callback that throws is called once and does not leave the server up`, async () => {
      let calls = 0
      const app = new AsterFlow({ driver, logger: new QuietLogger() }).controller(ping())
      await expect(start(app, [...args(0), () => { calls++; throw new Error('callback') }])).rejects.toThrow('callback')
      expect(calls).toBe(1)
      expect(app.driver.server).toBeUndefined()
    })
  }

  test('a failure to stop the server is logged and the hook error is still the one reported', async () => {
    const errors: string[] = []
    class Recorder extends Logger {
      protected override write(level: string, message: string): void { if (level === 'error') errors.push(message) }
    }
    const app = new AsterFlow({ driver: adapters.node, logger: new Recorder() })
      .use(Plugin.create({ name: 'flaky' }).on('afterInitialize', () => { throw new Error('registration failed') }))
    const close = app.driver.close
    app.driver.close = () => Promise.reject(new Error('stuck'))
    await expect(app.listen({ port: 0 })).rejects.toThrow('registration failed')
    expect(errors).toEqual(['Failed to stop the server after a failed listen()'])
    app.driver.close = close
    await app.close({ force: true })
  })
})

describe('close()', () => {
  for (const { name, driver, args } of CASES) {
    test(`${name}: waits for the request in flight and then stops accepting`, async () => {
      let enter: () => void = () => {}
      let release: () => void = () => {}
      const entered = new Promise<void>((resolve) => { enter = resolve })
      const released = new Promise<void>((resolve) => { release = resolve })
      const app = new AsterFlow({ driver, logger: new QuietLogger() }).controller(new Method({ path: '/slow' }).handler(async ({ response }) => {
        enter()
        await released
        return response.send('done')
      }))
      await start(app, args(0))
      const server = app.driver.server as unknown as { port?: number, address?: () => AddressInfo }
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
    new AsterFlow({ driver: adapters.node, logger: new QuietLogger() })
      .use(Plugin.create({ name: 'closer' }).on('beforeClose', beforeClose).on('onClose', onClose))

  test('a failing beforeClose does not skip the server stop nor onClose', async () => {
    let closed = 0
    const app = closing(() => { throw new Error('flush') }, () => { closed++ })
    await app.listen({ port: 0 })
    await expect(app.close()).rejects.toThrow('flush')
    expect(closed).toBe(1)
    expect(app.driver.server).toBeUndefined()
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
    const close = app.driver.close
    app.driver.close = () => Promise.reject(new Error('stuck'))
    await expect(app.close()).rejects.toThrow('stuck')
    expect(closed).toBe(0)
    app.driver.close = close
    await app.close()
    expect(closed).toBe(1)
  })
})

test('asterflow and the adapters load without express and fastify installed', () => {
  const build = Bun.spawnSync([process.execPath, 'build', join(import.meta.dir, '../core/src/index.ts'), '--target=node', '--packages=external'])
  const output = build.stdout.toString()
  // Booleans on purpose: a failed match would print the whole bundle.
  expect(build.exitCode).toBe(0)
  expect(/(?:from|import|require\()\s*["'](?:express|fastify)["']/.test(output)).toBe(false)
})
