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

describe('getBody({ maxBytes }) with maxBodyBytes: Infinity', () => {
  test('a chunked body is read with maxBytes as the read limit', async () => {
    const request = createNodeRequest(chunked(['12345', '67890']) as never)
    request.limits = { maxBodyBytes: Infinity }
    const err = await (request.getBody({ maxBytes: 3 }) as Promise<unknown>).catch((e: unknown) => e)
    expect(BodyTooLargeError.is(err) && err.limit).toBe(3)
    expect(request.limits?.maxBodyBytes).toBe(Infinity)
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
