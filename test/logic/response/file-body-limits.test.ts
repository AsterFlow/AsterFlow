import { describe, expect, test } from 'bun:test'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { createServer } from 'http'
import { PassThrough } from 'stream'
import { AsterRequest, BodyTooLargeError, type RequestAbstract } from '../../../packages/request/src/index'
import { AsterResponse, FileBody, ResponseStream } from '../../../packages/response/src/index'
import { tempDir } from '../../helpers/temp-dir'
import { request as createBunRequest } from '../../../core/src/runtime/bun'
import { request as createNodeRequest } from '../../../core/src/runtime/node'

const chunked = (chunks: string[]) => {
  const stream = new PassThrough() as PassThrough & Record<string, unknown>
  Object.assign(stream, { headers: { 'transfer-encoding': 'chunked' }, url: '/', method: 'POST' })
  queueMicrotask(() => {
    for (const chunk of chunks) stream.write(chunk)
    stream.end()
  })
  return stream
}

const base = (getBody: RequestAbstract['getBody'], size?: () => number | undefined): RequestAbstract => ({
  getBody,
  getBodySize: size,
  getHeaders: () => ({}),
  getTarget: () => '/',
  getMethod: () => 'POST'
})

describe('per-call limit is passed explicitly to the base', () => {
  test('maxBodyBytes is never mutated; a base reading the limit asynchronously still gets it', async () => {
    let seen: unknown
    const request = new AsterRequest(undefined as never, base(async (options) => {
      await Promise.resolve()
      seen = options?.limit
      throw new BodyTooLargeError(options?.limit ?? 0)
    }))
    request.limits = { maxBodyBytes: Infinity }
    const pending = request.getBody({ maxBytes: 3 }) as Promise<unknown>
    expect(request.limits?.maxBodyBytes).toBe(Infinity)
    const err = await pending.catch((e: unknown) => e)
    expect(seen).toBe(3)
    expect(BodyTooLargeError.is(err) && err.perCall).toBe(true)
  })

  test('without an app limit, the memoized per-call failure makes a following plain getBody() reject with the per-call limit', async () => {
    const request = createNodeRequest(chunked(['12345', '67890']) as never)
    request.limits = { maxBodyBytes: Infinity }
    await (request.getBody({ maxBytes: 3 }) as Promise<unknown>).catch(() => undefined)
    const err = await (request.getBody() as Promise<unknown>).catch((e: unknown) => e)
    expect(BodyTooLargeError.is(err) && [err.limit, err.perCall]).toEqual([3, true])
    expect((err as Error).message).toContain('per-call')
  })

  test('non-limit errors and synchronous bases pass through unchanged', async () => {
    const boom = new Error('boom')
    const failing = new AsterRequest(undefined as never, base(() => Promise.reject(boom)))
    expect(await (failing.getBody({ maxBytes: 3 }) as Promise<unknown>).catch((e: unknown) => e)).toBe(boom)
    const sync = new AsterRequest(undefined as never, base(() => 'ab', () => 2))
    expect(sync.getBody({ maxBytes: 3 })).toBe('ab')
  })

  test('declared Content-Length and size-checked rejections carry perCall; the global limit does not', async () => {
    const declared = createNodeRequest({ headers: { 'content-length': '10' }, url: '/', method: 'POST' } as never)
    const e1 = await (declared.getBody({ maxBytes: 3 }) as Promise<unknown>).catch((e: unknown) => e)
    expect(BodyTooLargeError.is(e1) && e1.perCall).toBe(true)
    const sized = new AsterRequest(undefined as never, base(async () => 'abcdef', () => 6))
    sized.limits = { maxBodyBytes: 100 }
    const e2 = await (sized.getBody({ maxBytes: 3 }) as Promise<unknown>).catch((e: unknown) => e)
    expect(BodyTooLargeError.is(e2) && e2.perCall).toBe(true)
    expect(new BodyTooLargeError(5).perCall).toBe(false)
  })

  test('limit is accepted as an alias of maxBytes (AsterRequest used as a base)', async () => {
    const request = createNodeRequest(chunked(['12345']) as never)
    await expect(request.getBody({ limit: 2 }) as Promise<unknown>).rejects.toBeInstanceOf(BodyTooLargeError)
  })

  test('Bun base honours options.limit', async () => {
    const request = createBunRequest(new Request('http://x/', { method: 'POST', body: 'abcdef' }))
    const err = await (request.getBody({ maxBytes: 2 }) as Promise<unknown>).catch((e: unknown) => e)
    expect(BodyTooLargeError.is(err) && err.perCall).toBe(true)
  })
})

describe('FileBody', () => {
  const dir = tempDir('filebody-')
  const file = join(dir, 'a.txt')
  writeFileSync(file, 'hello world')

  test('open reads size (with range) and streams through a real Node server, closing the fd', async () => {
    const body = await FileBody.open(file, { start: 6 })
    expect([body.size, body.path, typeof body.fd]).toEqual([5, file, 'number'])
    const server = createServer((_req, res) => {
      void AsterResponse.create().stream(body, { length: body.size }).toServerResponse(res)
    })
    await new Promise<void>((r) => server.listen(0, r))
    const { port } = server.address() as { port: number }
    const res = await fetch(`http://127.0.0.1:${port}/`)
    expect([await res.text(), res.headers.get('content-length')]).toEqual(['world', '5'])
    server.close()
    await new Promise((r) => setTimeout(r, 20))
    expect(body.closed).toBe(true)
    await body.close()
    expect(() => body[Symbol.asyncIterator]()).toThrow('already consumed')
  })

  test('toResponse (Bun/Fetch path) streams the file', async () => {
    const body = await FileBody.open(file, { end: 4 })
    const res = AsterResponse.create().stream(body).toResponse()
    expect(await res.text()).toBe('hello')
    await new Promise((r) => setTimeout(r, 20))
    expect(body.closed).toBe(true)
  })

  test('discard (HEAD/204) closes the fd without reading', async () => {
    const body = await FileBody.open(file)
    await ResponseStream.discard(body)
    await new Promise((r) => setTimeout(r, 10))
    expect(body.closed).toBe(true)
    await body.close()
  })

  test('close after iteration started destroys the stream', async () => {
    const body = await FileBody.open(file)
    const it = body[Symbol.asyncIterator]()
    await body.close()
    expect(body.closed).toBe(true)
    await it.return?.()
  })

  test('open rejects on a missing file; a range past EOF is a RangeError', async () => {
    await expect(FileBody.open(join(dir, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(FileBody.open(file, { start: 50 })).rejects.toBeInstanceOf(RangeError)
  })

  test('fromHandle closes the handle when stat fails', async () => {
    let closed = false
    const handle = { stat: () => Promise.reject(new Error('stat')), close: async () => { closed = true } }
    await expect(FileBody.fromHandle(file, handle as never)).rejects.toThrow('stat')
    expect(closed).toBe(true)
  })
})
