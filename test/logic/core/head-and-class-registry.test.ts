import { afterEach, describe, expect, test } from 'bun:test'
import type { ServerResponse, IncomingMessage } from 'http'
import { PassThrough } from 'stream'
import { AsterFlow, Logger, type LogLevel } from '../../../core/src/index'
import { ClassRegistry, Mixin, MixinPhaseError, Plugin } from '../../../packages/plugin/src/index'
import { IncomingBody } from '../../../core/src/runtime/IncomingBody'
import { AsterResponse } from '../../../packages/response/src/controllers/Response'
import { Method } from '../../../packages/router/src/index'
import { request as createBunRequest } from '../../../core/src/runtime/bun'
import { on } from '../../helpers/runtime'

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
  test('asHead(): no body sent, Content-Length kept, streams discarded, null-body status untouched', async () => {
    const text = new AsterResponse().success('hello' as never).asHead()
    expect(text.isHead()).toBe(true)
    expect(text.serialize().body).toBe('hello')
    const sent = text.toResponse()
    expect(sent.body).toBeNull()
    expect(sent.headers.get('Content-Length')).toBe('5')

    const bytes = new AsterResponse().success(new Uint8Array(3) as never).asHead().toResponse()
    expect(bytes.headers.get('Content-Length')).toBe('3')

    const encoded = new AsterResponse().success('x' as never).setHeader('Content-Encoding', 'gzip').asHead().toResponse()
    expect(encoded.headers.has('Content-Length')).toBe(false)

    const cancelled = Promise.withResolvers<void>()
    const stream = new ReadableStream({ cancel() { cancelled.resolve() } })
    expect(await new AsterResponse().stream(stream).asHead().toResponse().text()).toBe('')
    await cancelled.promise

    expect(new AsterResponse().status(204 as never).asHead().toResponse().body).toBeNull()
    expect(new AsterResponse().success('x' as never).isHead()).toBe(false)
  })

  test('asHead(): toServerResponse() sends no body even when the message is not a HEAD', () => {
    const calls: unknown[][] = []
    const output = { req: { method: 'GET' }, writeHead: (...args: unknown[]) => calls.push(args), end: (...args: unknown[]) => calls.push(args) }
    void new AsterResponse().success('hello' as never).asHead().toServerResponse(output as unknown as ServerResponse)
    expect(calls[0]?.[1]).toMatchObject({ 'content-length': '5' })
    expect(calls[1]).toEqual([])
  })

  for (const [name, runtime] of [['bun', 'bun'], ['node', 'node']] as const) {
    test(`${name}: dispatch marks HEAD after onSend (hooks still see the body), also on the 500 path`, async () => {
      const seen: unknown[] = []
      const app = on(new AsterFlow({ logger: new QuietLogger() }), runtime)
        .use(Plugin.create({ name: 'peek' }).on('onSend', ({ response }) => { seen.push(response.serialize().body) }))
        .controller(new Method({ path: '/r' }).handler(({ response }) => response.success('body')))
        .controller(new Method({ path: '/boom' }).handler(() => { throw new Error('x') }))
      const run = (path: string) => app.adapter.dispatch(createBunRequest(new Request(`http://x${path}`, { method: 'HEAD' })) as never, (response: AsterResponse) => response.toResponse())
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
