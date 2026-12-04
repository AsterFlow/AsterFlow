import { describe, expect, test } from 'bun:test'
import { Readable } from 'node:stream'
import { AsterFlow, ErrorLog, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { AsterRequest, BodyTooLargeError, createNodeRequest } from '../packages/request/src/index'
import { BodyLimit } from '../packages/request/src/utils/BodyLimit'
import { Match, Method } from '../packages/router/src/index'

class QuietLogger extends Logger {
  override info() {}
  override warn() {}
  override error() {}
}

const app = () => new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new QuietLogger() })
  .controller(new Method({ path: '/n/:id.number', methods: ['get'] }).handler(({ response }) => response.success('ok')))
  .controller(new Method({ path: '/static', methods: ['get'] }).handler(({ response }) => response.success('ok')))

describe('Match.params and ErrorLog export', () => {
  test('ok on a valid dynamic route and on a static route', () => {
    const a = app()
    expect(a.routes.match('GET', '/n/7')?.params).toEqual({ id: 7 })
    expect(a.routes.match('GET', '/static')?.params).toEqual({})
  })

  test('a cast error is thrown as the exported ErrorLog', () => {
    const match = app().routes.match('GET', '/n/abc')
    expect(match).toBeInstanceOf(Match)
    expect(() => match!.params).toThrow(ErrorLog as never)
  })
})

describe('getHeaders() cache is on by default', () => {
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

describe('Node applies the declared Content-Length', () => {
  const structural = (contentLength?: string) => Object.assign(Readable.from([Buffer.from('{"a":1}')]), {
    headers: { 'content-type': 'application/json', ...contentLength && { 'content-length': contentLength } }, method: 'POST', url: '/'
  })

  test('a declared length over maxBodyBytes is a 413', async () => {
    const request = createNodeRequest(structural('5000') as never)
    request.limits = { maxBodyBytes: 100 }
    const err = await (request.getBody() as Promise<unknown>).catch((e: unknown) => e)
    expect(BodyTooLargeError.is(err)).toBe(true)
  })

  test('under the limit, or without Content-Length, the parsed body is returned', async () => {
    const small = createNodeRequest(structural('7') as never)
    small.limits = { maxBodyBytes: 100 }
    expect(await small.getBody()).toEqual({ a: 1 })
    const none = createNodeRequest(structural() as never)
    none.limits = { maxBodyBytes: 100 }
    expect(await none.getBody()).toEqual({ a: 1 })
  })
})

describe('BodyLimit drain options', () => {
  const source = (chunks: number, log: { reads: number, cancelled: boolean }) => new ReadableStream<Uint8Array>({
    pull(controller) {
      log.reads++
      if (log.reads > chunks) return controller.close()
      controller.enqueue(new Uint8Array(8))
    },
    cancel() { log.cancelled = true }
  })

  test('with a cap, the rest of the upload is drained (finite body ends without cancel)', async () => {
    const log = { reads: 0, cancelled: false }
    await expect(BodyLimit.bytes(source(5, log), 10, { cap: 1024 })).rejects.toBeInstanceOf(BodyTooLargeError)
    await Bun.sleep(5)
    expect(log.reads).toBe(6)
    expect(log.cancelled).toBe(false)
  })

  test('the cap bounds the drain, then the source is cancelled', async () => {
    const log = { reads: 0, cancelled: false }
    await expect(BodyLimit.bytes(source(1000, log), 10, { cap: 16 })).rejects.toBeInstanceOf(BodyTooLargeError)
    await Bun.sleep(5)
    expect(log.cancelled).toBe(true)
    expect(log.reads).toBeLessThan(10)
  })

  test('a source that errors during the drain never rejects the drain', async () => {
    const reader = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new Error('reset')) } }).getReader()
    expect(await BodyLimit.drain(reader, { cap: 16 })).toBeUndefined()
  })
})
