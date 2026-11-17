import { afterEach, describe, expect, test } from 'bun:test'
import { EventEmitter } from 'events'
import express from 'express'
import fastify from 'fastify'
import { mkdtempSync, writeFileSync } from 'fs'
import { open } from 'fs/promises'
import type { Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { AsterFlow, Logger, ValidationIssues, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { DisconnectSignal } from '../packages/request/src/index'
import { FileBody } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'

class QuietLogger extends Logger {
  protected override createChild(): this {
    return new QuietLogger() as this
  }
  readonly lines: string[] = []
  protected override write(level: LogLevel, message: string): void {
    this.lines.push(`${level}:${message}`)
  }
}

type App = { listen: (...args: never[]) => Promise<void>, close(): Promise<void>, driver: AnyAdapter }
const apps: App[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close()
})

type Runtime = 'bun' | 'express' | 'fastify'

async function serve(runtime: Runtime, make: () => Promise<FileBody>, bodies: FileBody[]): Promise<string> {
  const route = new Method({ path: '/file', methods: ['get', 'head'] }).handler(async ({ response }) => {
    const body = await make()
    bodies.push(body)
    return response.stream(body, { length: body.size })
  })
  const app = new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger: new QuietLogger() }).controller(route) as unknown as App
  apps.push(app)
  if (runtime === 'bun') {
    await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
    return (app.driver.server as unknown as Bun.Server<unknown>).url.origin
  }
  if (runtime === 'express') await Reflect.apply(app.listen, app, [express(), 0, '127.0.0.1'])
  else await Reflect.apply(app.listen, app, [fastify(), { port: 0, host: '127.0.0.1' }, () => {}])
  return `http://127.0.0.1:${((app.driver.server as HttpServer).address() as AddressInfo).port}`
}

/** Espera `check()` virar verdadeiro (falha com mensagem clara depois de `ms`). */
async function until(check: () => boolean, label: string, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

const dir = mkdtempSync(join(tmpdir(), 'filebody13-'))
const small = join(dir, 'small.txt')
writeFileSync(small, 'hello world')
const big = join(dir, 'big.bin')
writeFileSync(big, Buffer.alloc(32 * 1024 * 1024, 'a'))

describe('FileBody on real servers (port 0)', () => {
  for (const runtime of ['bun', 'express', 'fastify'] as const) {
    test(`${runtime}: full GET sends the bytes and closes the fd`, async () => {
      const bodies: FileBody[] = []
      const url = await serve(runtime, () => FileBody.open(small), bodies)
      const res = await fetch(`${url}/file`, { signal: AbortSignal.timeout(3000) })
      expect(await res.text()).toBe('hello world')
      await until(() => bodies[0]!.closed, 'fd release after GET')
    })

    test(`${runtime}: HEAD discards the body and releases the fd`, async () => {
      const bodies: FileBody[] = []
      const url = await serve(runtime, () => FileBody.open(small), bodies)
      const res = await fetch(`${url}/file`, { method: 'HEAD', signal: AbortSignal.timeout(3000) })
      expect(res.status).toBe(200)
      await until(() => bodies[0]!.closed, 'fd release after HEAD')
    })

    test(`${runtime}: client abort mid-stream releases the fd`, async () => {
      const bodies: FileBody[] = []
      const url = await serve(runtime, () => FileBody.open(big), bodies)
      const controller = new AbortController()
      const res = await fetch(`${url}/file`, { signal: controller.signal })
      const reader = res.body!.getReader()
      await reader.read()
      controller.abort()
      await reader.cancel().catch(() => undefined)
      await until(() => bodies[0]!.closed, 'fd release after abort', 5000)
    })
  }
})

describe('FileBody close() and ranges', () => {
  test('close() after the stream started resolves only once the fd is released', async () => {
    const body = await FileBody.open(big)
    const it = body[Symbol.asyncIterator]()
    await it.next()
    expect(body.closed).toBe(false)
    await body.close()
    expect(body.closed).toBe(true)
    await body.close()
  })

  test('close() before reading closes the handle; destroy() is idempotent', async () => {
    const body = await FileBody.open(small)
    body.destroy()
    await body.close()
    expect(body.closed).toBe(true)
  })

  test('invalid ranges throw RangeError and close the handle', async () => {
    for (const range of [{ start: -1 }, { start: 1.5 }, { start: 5, end: 2 }, { end: -1 }, { start: 11 }, { start: 50 }]) {
      const handle = await open(small, 'r')
      await expect(FileBody.fromHandle(small, handle, range)).rejects.toBeInstanceOf(RangeError)
      await expect(handle.stat()).rejects.toThrow()
    }
    await expect(FileBody.open(small, { start: 99 })).rejects.toBeInstanceOf(RangeError)
  })

  test('valid edge ranges', async () => {
    const last = await FileBody.open(small, { start: 10 })
    expect(last.size).toBe(1)
    await last.close()
    const clamped = await FileBody.open(small, { start: 6, end: 999 })
    expect(clamped.size).toBe(5)
    await clamped.close()
    const emptyFile = join(dir, 'empty.txt')
    writeFileSync(emptyFile, '')
    const empty = await FileBody.open(emptyFile)
    expect(empty.size).toBe(0)
    await empty.close()
    expect(() => FileBody.checkRange(0, undefined, 0)).not.toThrow()
  })
})

describe('coverage: ValidationIssues and DisconnectSignal', () => {
  test('ValidationIssues static and instance', () => {
    expect(new ValidationIssues()).toBeInstanceOf(ValidationIssues)
    expect(ValidationIssues.from(new Error('boom'))).toEqual({ message: 'Error: boom' })
    expect(ValidationIssues.from(null)).toEqual({})
  })

  test('abort listener fires on close and runs once', () => {
    expect(new DisconnectSignal()).toBeInstanceOf(DisconnectSignal)
    const output = Object.assign(new EventEmitter(), { writableFinished: false, destroyed: false })
    const input = Object.assign(new EventEmitter(), { complete: false })
    const signal = DisconnectSignal.from(output as never, input as never)
    let fired = 0
    signal.addEventListener('abort', () => fired++)
    expect(output.listenerCount('close')).toBe(1)
    input.emit('close')
    expect(signal.aborted).toBe(true)
    output.emit('close')
    expect(fired).toBe(1)
    expect(output.listenerCount('close')).toBe(0)
    expect(input.listenerCount('close')).toBe(0)
  })
})
