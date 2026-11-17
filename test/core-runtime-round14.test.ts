import { describe, expect, test } from 'bun:test'
import { AsterFlow, ErrorLog, Logger, RouteMatch } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { AsterRequest, BodyLimit, BodyTooLargeError, createFastifyRequest } from '../packages/request/src/index'
import { Method } from '../packages/router/src/index'

class QuietLogger extends Logger {
  override info() {}
  override warn() {}
  override error() {}
}

const app = () => new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new QuietLogger() })
  .controller(new Method({ path: '/n/:id.number', methods: ['get'] }).handler(({ response }) => response.success('ok')))
  .controller(new Method({ path: '/static', methods: ['get'] }).handler(({ response }) => response.success('ok')))

describe('round 4: RouteMatch.tryParams() and ErrorLog export', () => {
  test('ok on a valid dynamic route and on a static route', () => {
    const a = app()
    expect(a.matchRoute('GET', '/n/7')?.tryParams()).toEqual({ ok: true, params: { id: 7 } })
    expect(a.matchRoute('GET', '/static')?.tryParams()).toEqual({ ok: true, params: {} })
  })

  test('a cast error comes back as ErrorLog instead of throwing', () => {
    const match = app().matchRoute('GET', '/n/abc')
    expect(match).toBeInstanceOf(RouteMatch)
    const result = match!.tryParams()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toBeInstanceOf(ErrorLog)
  })

  test('a non-ErrorLog failure is wrapped in an ErrorLog', () => {
    const match = app().matchRoute('GET', '/n/7')!
    Object.defineProperty(match, 'params', { get: () => { throw new Error('boom') } })
    const result = match.tryParams()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toBeInstanceOf(ErrorLog)
    const other = app().matchRoute('GET', '/n/7')!
    Object.defineProperty(other, 'params', { get: () => { throw 'raw' } })
    expect(other.tryParams().ok).toBe(false)
  })
})

describe('round 4: getHeaders() cache is on by default', () => {
  test('cached by default and reset when the base is replaced', () => {
    let reads = 0
    const base = (origin: string) => ({ getBody: () => undefined, getHeaders: () => { reads++; return { origin } }, getMethod: () => 'GET', getPathname: () => '/' })
    const request = new AsterRequest({} as never, base('a'))
    expect(request.getHeaders()).toBe(request.getHeaders())
    expect(reads).toBe(1)
    ;(request as unknown as { base: unknown }).base = base('b')
    expect(request.getHeaders().origin).toBe('b')
    expect(request.getRawHeaders()).toEqual([['origin', 'b']])
  })
})

describe('round 4: structural Fastify applies the declared Content-Length', () => {
  const structural = (contentLength?: string) => ({ headers: contentLength ? { 'content-length': contentLength } : {}, body: { a: 1 }, method: 'POST', url: '/' })

  test('a declared length over maxBodyBytes is a 413', async () => {
    const request = createFastifyRequest(structural('5000') as never)
    request.maxBodyBytes = 100
    const err = await (request.getBody() as Promise<unknown>).catch((e: unknown) => e)
    expect(BodyTooLargeError.is(err)).toBe(true)
  })

  test('under the limit, or without Content-Length, the parsed body is returned', async () => {
    const small = createFastifyRequest(structural('7') as never)
    small.maxBodyBytes = 100
    expect(await small.getBody()).toEqual({ a: 1 })
    const none = createFastifyRequest(structural() as never)
    none.maxBodyBytes = 100
    expect(await none.getBody()).toEqual({ a: 1 })
  })
})

describe('round 4: BodyLimit.drainCap', () => {
  const source = (chunks: number, log: { reads: number, cancelled: boolean }) => new ReadableStream<Uint8Array>({
    pull(controller) {
      log.reads++
      if (log.reads > chunks) return controller.close()
      controller.enqueue(new Uint8Array(8))
    },
    cancel() { log.cancelled = true }
  })

  test('with a cap, the rest of the upload is drained (finite body ends without cancel)', async () => {
    const previous = BodyLimit.drainCap
    BodyLimit.drainCap = 1024
    try {
      const log = { reads: 0, cancelled: false }
      await expect(BodyLimit.bytes(source(5, log), 10)).rejects.toBeInstanceOf(BodyTooLargeError)
      await Bun.sleep(5)
      expect(log.reads).toBe(6)
      expect(log.cancelled).toBe(false)
    } finally {
      BodyLimit.drainCap = previous
    }
  })

  test('the cap bounds the drain, then the source is cancelled', async () => {
    const previous = BodyLimit.drainCap
    BodyLimit.drainCap = 16
    try {
      const log = { reads: 0, cancelled: false }
      await expect(BodyLimit.bytes(source(1000, log), 10)).rejects.toBeInstanceOf(BodyTooLargeError)
      await Bun.sleep(5)
      expect(log.cancelled).toBe(true)
      expect(log.reads).toBeLessThan(10)
    } finally {
      BodyLimit.drainCap = previous
    }
  })

  test('a source that errors during the drain never rejects the drain', async () => {
    const reader = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new Error('reset')) } }).getReader()
    const previous = BodyLimit.drainCap
    BodyLimit.drainCap = 16
    try {
      expect(await BodyLimit.drain(reader)).toBeUndefined()
    } finally {
      BodyLimit.drainCap = previous
    }
  })
})
