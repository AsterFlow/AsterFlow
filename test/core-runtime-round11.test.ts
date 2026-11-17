import { describe, expect, test } from 'bun:test'
import { PassThrough } from 'stream'
import { BodyTooLargeError, createExpressRequest, createNodeRequest } from '../packages/request/src/index'

const chunked = (chunks: string[]) => {
  const stream = new PassThrough() as PassThrough & Record<string, unknown>
  Object.assign(stream, { headers: { 'transfer-encoding': 'chunked' }, url: '/', method: 'POST' })
  queueMicrotask(() => {
    for (const chunk of chunks) stream.write(chunk)
    stream.end()
  })
  return stream
}

describe('getBody({ maxBytes }) without a global maxBodyBytes', () => {
  test('a chunked body is read with maxBytes as the read limit', async () => {
    const request = createNodeRequest(chunked(['12345', '67890']) as never)
    expect(request.maxBodyBytes).toBeUndefined()
    const err = await (request.getBody({ maxBytes: 3 }) as Promise<unknown>).catch((e: unknown) => e)
    expect(BodyTooLargeError.is(err) && err.limit).toBe(3)
    // O limite emprestado é restaurado.
    expect(request.maxBodyBytes).toBeUndefined()
  })

  test('a chunked body under maxBytes resolves', async () => {
    const request = createNodeRequest(chunked(['ab', 'c']) as never)
    expect(String(await request.getBody({ maxBytes: 10 }))).toBe('abc')
    expect(String(await request.getBody())).toBe('abc')
  })

  test('limitation: an Express body already parsed as an object without Content-Length is not checked', async () => {
    const request = createExpressRequest({ headers: { 'transfer-encoding': 'chunked' }, body: { big: 'x'.repeat(100) }, url: '/', method: 'POST' } as never)
    expect(await request.getBody({ maxBytes: 3 })).toEqual({ big: 'x'.repeat(100) })
  })
})

describe('per-class getHeaders() cache', () => {
  test('a subclass turns the cache on without touching AsterRequest', async () => {
    const { AsterRequest } = await import('../packages/request/src/index')
    class Cached extends AsterRequest { static override cacheHeaders = true }
    const request = createNodeRequest(chunked([]) as never, Cached as never)
    expect(request).toBeInstanceOf(Cached)
    expect(request.getHeaders()).toBe(request.getHeaders())
    expect(AsterRequest.cacheHeaders).toBe(true)
  })
})
