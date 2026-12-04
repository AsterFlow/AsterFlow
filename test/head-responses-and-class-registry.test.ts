import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import type { Server as HttpServer, ServerResponse } from 'http'
import type { IncomingMessage } from 'http'
import { PassThrough } from 'stream'
import { AsterFlow, Logger, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { ClassRegistry, Mixin, MixinPhaseError, Plugin } from '../packages/plugin/src/index'
import { createBunRequest } from '../packages/request/src/adapters/bun'
import { IncomingBody } from '../packages/request/src/utils/IncomingBody'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { Method } from '../packages/router/src/index'

class QuietLogger extends Logger {
  readonly lines: string[] = []
  protected override createChild(): this {
    return this
  }

  protected override write(level: LogLevel, message: string): void {
    this.lines.push(`${level}:${message}`)
  }
}

const cleanup: Array<() => Promise<unknown> | unknown> = []
afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.()
})

class Box {
  value = 1
  read(): number { return this.value }
}

describe('ClassRegistry branches', () => {
  test('register after lock, missing method, duplicate overwrite and add conflicts throw', () => {
    const locked = new ClassRegistry()
    expect(locked.locked).toBe(false)
    expect(locked.size).toBe(0)
    locked.lock()
    expect(locked.locked).toBe(true)
    expect(() => locked.register(Mixin.into(Box), 'late')).toThrow(MixinPhaseError)

    const missing = new ClassRegistry()
    missing.register(Mixin.into(Box).overwrite('nope' as 'read', () => 0), 'a')
    expect(() => missing.lock()).toThrow('which does not exist')

    const duplicate = new ClassRegistry()
    duplicate.register(Mixin.into(Box).overwrite('read', () => 2), 'a')
    duplicate.register(Mixin.into(Box).overwrite('read', () => 3), 'b')
    expect(() => duplicate.lock()).toThrow('with the same priority')

    const add = new ClassRegistry()
    add.register(Mixin.into(Box).add({ read: () => 0 }), 'a')
    expect(() => add.lock()).toThrow('already exists')
  })

  test('accessor mirrors a field (get and set); upgrade skips prototype-less objects', () => {
    const registry = new ClassRegistry()
    registry.register(Mixin.into(Box).accessor('alias', 'value'), 'a')
    registry.lock()
    const box = new (registry.get(Box))() as Box & { alias: number }
    expect(box.alias).toBe(1)
    box.alias = 5
    expect(box.value).toBe(5)

    const bare = Object.create(null) as object
    registry.upgrade(bare)
    expect(Object.getPrototypeOf(bare)).toBeNull()
    const plain = new Box()
    new ClassRegistry().upgrade(plain)
    expect(Object.getPrototypeOf(plain)).toBe(Box.prototype)
  })
})

describe('HEAD responses carry no body on any transport', () => {
  test('asHead(): null body, Content-Length kept, streams discarded, null-body status untouched', async () => {
    const text = new AsterResponse().success('hello' as never).asHead()
    expect(text.isHead()).toBe(true)
    const outgoing = text.serialize()
    expect(outgoing.body).toBeNull()
    expect(outgoing.headers.get('Content-Length')).toBe('5')

    const bytes = new AsterResponse().success(new Uint8Array(3) as never).asHead().serialize()
    expect(bytes.headers.get('Content-Length')).toBe('3')

    const encoded = new AsterResponse().success('x' as never).setHeader('Content-Encoding', 'gzip').asHead().serialize()
    expect(encoded.headers.has('Content-Length')).toBe(false)

    let cancelled = false
    let onCancel!: () => void
    const cancelledP = new Promise<void>((resolve) => { onCancel = resolve })
    const stream = new ReadableStream({ cancel() { cancelled = true; onCancel() } })
    expect(new AsterResponse().stream(stream).asHead().serialize().body).toBeNull()
    await cancelledP
    expect(cancelled).toBe(true)

    const noContent = new AsterResponse().status(204 as never).asHead().serialize()
    expect(noContent.body).toBeNull()
    expect(new AsterResponse().success('x' as never).isHead()).toBe(false)
  })

  for (const [name, driver] of Object.entries(adapters)) {
    test(`${name}: dispatch marks HEAD after onSend (hooks still see the body), also on the 500 path`, async () => {
      const seen: unknown[] = []
      const app = new AsterFlow({ driver, logger: new QuietLogger() })
        .use(Plugin.create({ name: 'peek' }).on('onSend', ({ response }) => { seen.push(response.serialize().body) }))
        .controller(new Method({ path: '/r' }).handler(({ response }) => response.success('body')))
        .controller(new Method({ path: '/boom' }).handler(() => { throw new Error('x') }))
      const run = (path: string) => app.driver.dispatch(createBunRequest(new Request(`http://x${path}`, { method: 'HEAD' })) as never, (response: AsterResponse) => response.serialize())
      const ok = await run('/r')
      expect(ok?.body).toBeNull()
      expect(ok?.headers.get('Content-Length')).toBe('4')
      expect(seen[0]).toBe('body')
      const failed = await run('/boom')
      expect(failed?.status).toBe(500)
      expect(failed?.body).toBeNull()
    })
  }
})

describe('IncomingBody.drain with the response it belongs to', () => {
  const fake = () => {
    const message = new PassThrough() as unknown as IncomingMessage
    return message
  }

  test('destroys the message only after the response finishes (or at once if already finished)', async () => {
    const message = fake()
    const response = new PassThrough() as unknown as ServerResponse
    IncomingBody.drain(message, { cap: 2, output: response })
    ;(message as unknown as PassThrough).write('abcdef')
    await new Promise((resolve) => setImmediate(resolve))
    expect(message.destroyed).toBe(false)
    response.emit('finish')
    expect(message.destroyed).toBe(true)

    const done = fake()
    IncomingBody.drain(done, { cap: 2, output: { writableFinished: true } as ServerResponse })
    const closed = new Promise((resolve) => done.once('close', resolve))
    ;(done as unknown as PassThrough).write('abcdef')
    if (!done.destroyed) await closed
    expect(done.destroyed).toBe(true)
  })
})

describe('Express adapter maxBodyBytes + body parser', () => {
  test('warns when a body parser is mounted and maxBodyBytes is set', async () => {
    const logger = new QuietLogger()
    const app = new AsterFlow({ driver: adapters.express, logger, maxBodyBytes: 10 })
    const instance = express()
    instance.use(express.json())
    await Reflect.apply(app.listen, app, [instance, 0, '127.0.0.1'])
    cleanup.push(() => app.close())
    expect(logger.lines.some((line) => line.includes('Express body parser is active'))).toBe(true)
    expect(app.driver.server as HttpServer).toBeDefined()
  })

  test('without a logger the warning goes to the console', async () => {
    const instance = express()
    instance.use(express.json())
    const driver = Object.assign(Object.create(Object.getPrototypeOf(adapters.express) as object) as typeof adapters.express, adapters.express, { logger: undefined, limits: { maxBodyBytes: 10 }, handle: undefined })
    const original = console.warn
    const warned: unknown[] = []
    console.warn = (...args: unknown[]) => { warned.push(args[0]) }
    try {
      await Reflect.apply(driver.listen, driver, [instance, 0, '127.0.0.1'])
      cleanup.push(() => driver.close())
    } finally {
      console.warn = original
    }
    expect(String(warned[0])).toContain('Express body parser is active')
  })
})
