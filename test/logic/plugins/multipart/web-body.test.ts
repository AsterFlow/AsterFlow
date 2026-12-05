import { describe, expect, test } from 'bun:test'
import { PassThrough, Writable } from 'stream'
import { parseMultipart } from '../../../../plugins/multipart/src/controllers/MultipartParser'
import { ErrorCodes } from '../../../../plugins/multipart/src/controllers/MultipartError'
import { pumpWebBody, resolveBody } from '../../../../plugins/multipart/src/utils/stream'

const B = 'webBodyBoundary'
const headers = { 'content-type': `multipart/form-data; boundary=${B}` }
const body = (size: number) => new TextEncoder().encode(
  `--${B}\r\nContent-Disposition: form-data; name="a"\r\n\r\nhi\r\n` +
  `--${B}\r\nContent-Disposition: form-data; name="f"; filename="x.txt"\r\nContent-Type: text/plain\r\n\r\n${'x'.repeat(size)}\r\n--${B}--\r\n`
)

/** A chunked (no Content-Length) Request; `onPull` counts how many chunks were pulled. */
function chunked(data: Uint8Array, chunk = 16384, pulls = { count: 0 }): Request {
  let offset = 0
  return new Request('http://x', {
    method: 'POST',
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls.count++
        if (offset >= data.length) return controller.close()
        controller.enqueue(data.slice(offset, offset + chunk))
        offset += chunk
      }
    })
  })
}

const webSource = (request: Request) => {
  const source = resolveBody(request)
  if (source?.kind !== 'web') throw new Error('expected web source')
  return source
}

describe('Web Request bodies', () => {
  test('fast path: Content-Length within the limit', async () => {
    const data = body(2048)
    const raw = new Request('http://x', { method: 'POST', body: data, headers: { 'content-length': String(data.length) } })
    const parsed = await parseMultipart({ raw, getHeaders: () => headers }, { fileHandling: { keepInMemory: true } })
    expect(parsed.fields.a).toBe('hi')
    expect(parsed.files[0]?.size).toBe(2048)
  })

  test('streaming path with backpressure for large bodies', async () => {
    const parsed = await parseMultipart({ raw: chunked(body(600 * 1024)), getHeaders: () => headers }, { fileHandling: { keepInMemory: true } })
    expect(parsed.files[0]?.size).toBe(600 * 1024)
  })

  test('declared Content-Length above the fast path still streams', async () => {
    const data = body(300)
    const raw = new Request('http://x', { method: 'POST', body: data, headers: { 'content-length': String(data.length) } })
    const parsed = await parseMultipart({ raw, getHeaders: () => headers }, { limits: { fileSize: 100 }, fileHandling: { keepInMemory: true } })
      .catch((error: { code: string }) => error)
    expect(parsed).toMatchObject({ code: ErrorCodes.LIMIT_FILE_SIZE })
  })

  test('limits trip mid-stream and stop pulling the body', async () => {
    const pulls = { count: 0 }
    const error = await parseMultipart(
      { raw: chunked(body(4 * 1024 * 1024), 16384, pulls), getHeaders: () => headers },
      { limits: { fileSize: 32 * 1024 }, fileHandling: { keepInMemory: true } }
    ).catch((err: { code: string }) => err)
    expect(error).toMatchObject({ code: ErrorCodes.LIMIT_FILE_SIZE })
    await Bun.sleep(5)
    expect(pulls.count).toBeLessThan(20)
  })

  test('body read errors reject the parse', async () => {
    const raw = new Request('http://x', {
      method: 'POST',
      body: new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new Error('boom')) } })
    })
    await expect(parseMultipart({ raw, getHeaders: () => headers })).rejects.toMatchObject({ code: ErrorCodes.PARSE_ERROR })
  })
})

describe('pumpWebBody', () => {
  test('fast path does not write once stopped', async () => {
    const sink = new PassThrough()
    const raw = new Request('http://x', { method: 'POST', body: 'abc', headers: { 'content-length': '3' } })
    await pumpWebBody(webSource(raw), sink, { fastPathLimit: 10, onChunk: () => {}, isStopped: () => true })
    expect(sink.writableEnded).toBe(false)
  })

  test('stream path does not end a sink stopped after the last chunk', async () => {
    let stopped = false
    const sink = new Writable({ write(_chunk, _enc, cb) { stopped = true; cb() } })
    await pumpWebBody(webSource(chunked(new Uint8Array(10))), sink, { fastPathLimit: 0, onChunk: () => {}, isStopped: () => stopped })
    expect(sink.writableEnded).toBe(false)
  })

  test('a sink closed while waiting for drain does not hang', async () => {
    const sink = new Writable({ highWaterMark: 1, write() { queueMicrotask(() => sink.destroy()) } })
    let stopped = false
    sink.on('close', () => { stopped = true })
    await pumpWebBody(webSource(chunked(new Uint8Array(64), 8)), sink, { fastPathLimit: 0, onChunk: () => {}, isStopped: () => stopped })
    expect(stopped).toBe(true)
  })
})
