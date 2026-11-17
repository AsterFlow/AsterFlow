import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import { request as httpRequest, type Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { z } from 'zod'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { Plugin } from '../packages/plugin/src/index'
import { HeaderMap } from '../packages/request/src/utils/headers'
import { IncomingBody } from '../packages/request/src/utils/IncomingBody'
import { Method } from '../packages/router/src/index'
import { AdapterErrors } from '../packages/adapter/src/utils/errorHandler'
import { BodyLimit, BodyTooLargeError } from '../packages/request/src/utils/BodyLimit'
import { ParsedBody } from '../packages/request/src/utils/ParsedBody'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { PassThrough } from 'stream'
import type { IncomingMessage } from 'http'

class QuietLogger extends Logger {
  protected override createChild(): this {
    return new QuietLogger() as this
  }
  protected override write(): void {}
}

type App = { listen: (...args: never[]) => Promise<void>, close(): Promise<void>, driver: AnyAdapter }
const apps: App[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close()
})

async function listen(app: unknown, runtime: 'node' | 'express' | 'fastify'): Promise<string> {
  const target = app as App
  apps.push(target)
  if (runtime === 'node') await Reflect.apply(target.listen, target, [{ port: 0, host: '127.0.0.1' }])
  if (runtime === 'express') await Reflect.apply(target.listen, target, [express(), 0, '127.0.0.1'])
  if (runtime === 'fastify') {
    const server = fastify()
    server.removeAllContentTypeParsers()
    server.addContentTypeParser('*', (_req, _payload, done) => done(null))
    await Reflect.apply(target.listen, target, [server, { port: 0, host: '127.0.0.1' }, () => {}])
  }
  return `http://127.0.0.1:${((target.driver.server as HttpServer).address() as AddressInfo).port}`
}

/** POST chunked; resolve com o status assim que a resposta chega (EPIPE depois disso é esperado). */
function upload(url: string, chunks: Buffer[]) {
  return new Promise<number>((resolve, reject) => {
    let answered = false
    const req = httpRequest(url, { method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      answered = true
      res.resume()
      res.on('end', () => resolve(res.statusCode ?? 0))
    })
    req.on('error', (err) => { if (!answered) reject(err) })
    const queue = [...chunks]
    const next = () => {
      const chunk = queue.shift()
      if (chunk === undefined) return req.end()
      req.write(chunk, () => setImmediate(next))
    }
    next()
  })
}

describe('HeaderMap', () => {
  test('flatten lower-cases keys, joins arrays and drops undefined', () => {
    expect(HeaderMap.flatten({ 'X-A': ['1', '2'], b: 'c', d: undefined } as never)).toEqual({ 'x-a': '1, 2', b: 'c' })
  })
})

describe('413 with an error path slower than drainGraceMs', () => {
  for (const runtime of ['node', 'express', 'fastify'] as const) {
    test(`${runtime}: the linked response still delivers the 413`, async () => {
      const previous = IncomingBody.drainGraceMs
      IncomingBody.drainGraceMs = 0
      try {
        // Determinístico (sem relógio): o onSend só termina depois que o drain
        // passou do limite (mensagem pausada) e depois de um timer criado após
        // o timer de graça (0ms), que dispara antes, na ordem de criação.
        const tick = (wait: (done: () => void) => void) => new Promise<void>((resolve) => wait(resolve))
        const slow = Plugin.create({ name: 'slow' }).on('onSend', async ({ request }) => {
          const raw = request.raw as IncomingMessage | { raw: IncomingMessage }
          const message = 'raw' in raw ? raw.raw : raw
          while (!message.isPaused() && !message.readableEnded && !message.destroyed) await tick(setImmediate)
          await tick((done) => setTimeout(done, 0))
          await tick((done) => setTimeout(done, 0))
        })
        const app = new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger: new QuietLogger(), maxBodyBytes: 1024 })
          .use(slow)
          .controller(new Method({ path: '/echo', methods: ['post'] }).schema(z.object({ a: z.string() })).handler(({ response, schema }) => response.success(schema)))
        const url = await listen(app, runtime)
        const big = Buffer.alloc(100 * 1024, 'a')
        expect(await upload(`${url}/echo`, [big, big, big])).toBe(413)
      } finally {
        IncomingBody.drainGraceMs = previous
      }
    })
  }
})

/** Stream que entrega `chunks` e cujo `cancel()` rejeita (exercita os `catch(() => undefined)`). */
function rejectingSource(chunks: string[]) {
  let cancelled: unknown = 'no'
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk)) },
    cancel(reason) { cancelled = reason; throw new Error('cancel failed') }
  })
  return { stream, cancelled: () => cancelled }
}

describe('BodyLimit callbacks', () => {
  test('declared length over the limit errors the stream and swallows a failing cancel', async () => {
    const source = rejectingSource([])
    const limited = BodyLimit.stream(source.stream, 2, '10')
    expect(new Response(limited).text()).rejects.toBeInstanceOf(BodyTooLargeError)
    await new Promise((resolve) => setImmediate(resolve))
    expect(source.cancelled()).toBeUndefined()
  })

  test('streamed bytes over the limit error the stream; cancel() forwards the reason', async () => {
    expect(BodyLimit.text(rejectingSource(['abc']).stream, 2)).rejects.toThrow('exceeds the limit of 2 bytes')
    const source = rejectingSource(['a'])
    const limited = BodyLimit.stream(source.stream, 10)
    await limited.cancel('stop').catch(() => undefined)
    expect(source.cancelled()).toBe('stop')
    expect(BodyTooLargeError.is(new BodyTooLargeError(1))).toBe(true)
  })
})

describe('ParsedBody.framework with a limit', () => {
  test('getBody() parses once and getBodyStream() replays the buffered bytes', async () => {
    const message = new PassThrough() as unknown as IncomingMessage
    message.headers = { 'content-type': 'application/json' }
    const body = ParsedBody.framework(message, 'X', () => ({ body: undefined, limit: 100 }))
    const pending = body.getBody()
    ;(message as unknown as PassThrough).end('{"a":1}')
    expect(await pending).toEqual({ a: 1 })
    expect(body.getBody()).toBe(pending)
    expect(await new Response(body.getBodyStream()).text()).toBe('{"a":1}')
  })
})

describe('AdapterErrors fallbacks', () => {
  test('toResponse, missingHandler, toError and bare', async () => {
    const thrown = new AsterResponse().status(418)
    expect(AdapterErrors.toResponse(thrown)).toBe(thrown)
    const original = console.error
    const logged: unknown[] = []
    console.error = (...args: unknown[]) => { logged.push(args) }
    try {
      expect(AdapterErrors.toResponse(new Error('x')).getStatus()).toBe(500)
    } finally {
      console.error = original
    }
    expect(logged).toHaveLength(1)
    const errors: unknown[] = []
    AdapterErrors.toResponse('s', { error: (...args: unknown[]) => { errors.push(args) } } as never)
    expect(errors).toHaveLength(1)
    expect(AdapterErrors.missingHandler().getStatus()).toBe(500)
    expect(AdapterErrors.toError('boom')).toMatchObject({ message: 'boom', cause: 'boom' })
    const err = new Error('e')
    expect(AdapterErrors.toError(err)).toBe(err)
    const bare = AdapterErrors.bare()
    expect(bare.status).toBe(500)
    expect(await bare.text()).toBe('')
  })
})
