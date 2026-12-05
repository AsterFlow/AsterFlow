import { afterEach, describe, expect, test } from 'bun:test'
import { createServer, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { Readable } from 'stream'
import { AsterResponse } from '../../../packages/response/src/controllers/Response'
import { ResponseStream, ResponseStreamError } from '../../../packages/response/src/controllers/ResponseStream'

const encoder = new TextEncoder()
const servers: Server[] = []

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    server.close()
  }
})

/** Node test server: each request goes through `handler`, which returns the `Promise` of the send. */
async function serve(handler: (output: ServerResponse) => void | Promise<void>, outcomes: Array<Promise<unknown>> = []): Promise<string> {
  const server = createServer((_request, output) => {
    const result = Promise.resolve(handler(output))
    outcomes.push(result.then(() => 'ok', (err: unknown) => err))
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function* chunks(...parts: Array<string | Uint8Array>) {
  for (const part of parts) yield part
}

describe('AsterResponse.stream()', () => {
  test('a ReadableStream body passes through toResponse() untouched', async () => {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('hello '))
        controller.enqueue(encoder.encode('world'))
        controller.close()
      }
    })
    const response = new AsterResponse().stream(source)

    expect(response.serialize().body).toBe(source)
    const sent = response.toResponse()
    expect(sent.headers.get('content-type')).toBe('application/octet-stream')
    expect(await sent.text()).toBe('hello world')
  })

  test('an async generator mixing strings and bytes is encoded chunk by chunk', async () => {
    const response = new AsterResponse().stream(chunks('a', encoder.encode('b'), 'c'), { contentType: 'text/plain' })
    const sent = response.toResponse()
    expect(sent.headers.get('content-type')).toBe('text/plain')
    expect(await sent.text()).toBe('abc')
  })

  test('a Node Readable is accepted as an async iterable', async () => {
    const response = new AsterResponse().stream(Readable.from([Buffer.from('node'), Buffer.from('-readable')]))
    expect(await response.toResponse().text()).toBe('node-readable')
  })

  test('a Blob sets Content-Type and Content-Length from its type and size', async () => {
    const blob = new Blob(['{"a":1}'], { type: 'application/json' })
    const response = new AsterResponse().stream(blob)

    expect(response.getHeader('content-type')).toStartWith('application/json')
    expect(response.getHeader('CONTENT-LENGTH')).toBe('7')
    const sent = response.toResponse()
    expect(await sent.json()).toEqual({ a: 1 })
  })

  test('Bun.file() is a Blob: type and size come from the file', async () => {
    const file = Bun.file(new URL('../../../package.json', import.meta.url))
    const response = new AsterResponse().stream(file)
    expect(response.getHeader('Content-Type')).toContain('application/json')
    expect(response.getHeader('Content-Length')).toBe(String(file.size))
    expect(await response.toResponse().json()).toEqual(expect.objectContaining({ name: 'asterflow' }))
  })

  test('an empty Blob without type falls back to octet-stream and no length', () => {
    const response = new AsterResponse().stream(new Blob([]))
    expect(response.getHeader('Content-Type')).toBe('application/octet-stream')
    expect(response.getHeader('Content-Length')).toBeUndefined()
  })

  test('explicit length and content type win over the Blob values', () => {
    const response = new AsterResponse().stream(new Blob(['abc'], { type: 'text/plain' }), { contentType: 'text/csv', length: 99 })
    expect(response.context.header as Record<string, string>).toEqual({ 'Content-Type': 'text/csv', 'Content-Length': '99' })
  })

  test('a stream passed to send() without a Content-Type defaults to octet-stream in serialize', () => {
    const outgoing = new AsterResponse().send(chunks('x') as never).serialize()
    expect(outgoing.headers.get('content-type')).toBe('application/octet-stream')
  })

  test('a stream sent with an explicit lowercase content-type keeps it', () => {
    const outgoing = new AsterResponse().setHeader('content-type', 'text/event-stream').send(chunks('x') as never).serialize()
    expect(outgoing.headers.get('content-type')).toBe('text/event-stream')
  })

  test('a null-body status cancels the stream and sends no body', async () => {
    let cancelled = false
    let onCancel = () => {}
    const cancel = new Promise<void>((resolve) => { onCancel = resolve })
    const source = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; onCancel() } })
    const sent = new AsterResponse().stream(source).status(204).toResponse()

    expect(sent.status).toBe(204)
    expect(sent.body).toBeNull()
    await cancel
    expect(cancelled).toBe(true)
  })

  test('cancelling the converted iterable runs the generator cleanup and destroys a Readable', async () => {
    let cleaned = false
    async function* infinite() {
      try {
        while (true) yield 'tick'
      } finally {
        cleaned = true
      }
    }
    const reader = new AsterResponse().stream(infinite()).toResponse().body!.getReader()
    await reader.read()
    await reader.cancel()
    expect(cleaned).toBe(true)

    const readable = Readable.from(['a', 'b', 'c'])
    const other = new AsterResponse().stream(readable).toResponse().body!.getReader()
    await other.read()
    await other.cancel()
    expect(readable.destroyed).toBe(true)
  })

  test('an iterator error errors the web stream', async () => {
    async function* failing() {
      yield 'a'
      throw new Error('boom')
    }
    const sent = new AsterResponse().stream(failing()).toResponse()
    await expect(sent.text()).rejects.toThrow('boom')
  })
})

describe('AsterResponse headers helpers', () => {
  test('getHeader and removeHeader are case-insensitive; setHeader replaces every spelling', () => {
    const response = new AsterResponse()
      .setHeader('Content-Length', '10')
      .setHeader('content-length', '11')
      .setHeader('X-Other', 'y')
    expect(response.context.header as Record<string, string>).toEqual({ 'content-length': '11', 'X-Other': 'y' })

    expect(response.getHeader('CONTENT-length')).toBe('11')
    expect(response.removeHeader('content-LENGTH')).toBe(response)
    expect(response.context.header as Record<string, string>).toEqual({ 'X-Other': 'y' })
    expect(response.removeHeader('missing')).toBe(response)
    expect(response.getHeader('missing')).toBeUndefined()
  })

  test('serialize() matches the existing serialization for plain bodies', () => {
    const json = new AsterResponse().success({ ok: true }).setCookie('a', '1').serialize()
    expect(json.status).toBe(200)
    expect(json.body).toBe('{"ok":true}')
    expect(json.headers.get('content-type')).toBe('application/json')
    expect(json.headers.getSetCookie()).toEqual(['a=1'])

    const text = new AsterResponse().send('plain' as never).serialize()
    expect(text.body).toBe('plain')
    expect(text.headers.get('content-type')).toBe('text/plain')

    const bytes = new Uint8Array([1, 2, 3])
    expect(new AsterResponse().send(bytes as never).serialize().body).toBe(bytes)
  })
})

describe('ResponseStream', () => {
  test('isStream recognises every StreamBody shape and nothing else', () => {
    expect(ResponseStream.isStream(new ReadableStream())).toBe(true)
    expect(ResponseStream.isStream(new Blob([]))).toBe(true)
    expect(ResponseStream.isStream(chunks())).toBe(true)
    expect(ResponseStream.isStream(Readable.from([]))).toBe(true)
    expect(ResponseStream.isStream({ a: 1 })).toBe(false)
    expect(ResponseStream.isStream('text')).toBe(false)
    expect(ResponseStream.isStream(new Uint8Array(1))).toBe(false)
    expect(ResponseStream.isStream(null)).toBe(false)
  })

  test('isNullBodyStatus', () => {
    for (const status of [101, 103, 204, 205, 304]) expect(ResponseStream.isNullBodyStatus(status)).toBe(true)
    expect(ResponseStream.isNullBodyStatus(200)).toBe(false)
  })

  test('discard releases every kind of source and ignores failures', async () => {
    let cancelled = false
    await ResponseStream.discard(new ReadableStream({ cancel() { cancelled = true } }))
    expect(cancelled).toBe(true)

    const locked = new ReadableStream()
    locked.getReader()
    await ResponseStream.discard(locked)

    await ResponseStream.discard(new Blob(['x']))

    const readable = Readable.from(['x'])
    await ResponseStream.discard(readable)
    expect(readable.destroyed).toBe(true)

    let finished = false
    async function* generator() {
      try {
        yield 'x'
      } finally {
        finished = true
      }
    }
    const iterable = generator()
    await iterable.next()
    await ResponseStream.discard(iterable)
    expect(finished).toBe(true)

    const broken: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }), return: async () => { throw new Error('x') } })
    }
    await expect(ResponseStream.discard(broken)).resolves.toBeUndefined()
  })

  test('ResponseStreamError keeps the cause and the aborted flag', () => {
    const cause = new Error('reset')
    const err = new ResponseStreamError('msg', { cause, aborted: true })
    expect(err.name).toBe('ResponseStreamError')
    expect(err.cause).toBe(cause)
    expect(err.aborted).toBe(true)
  })
})

describe('toServerResponse() streaming', () => {
  test('plain bodies stay synchronous', async () => {
    const results: unknown[] = []
    const url = await serve((output) => {
      results.push(new AsterResponse().success({ ok: true }).toServerResponse(output))
    })
    const sent = await fetch(url)
    expect(await sent.json()).toEqual({ ok: true })
    expect(results).toEqual([undefined])
  })

  test('streams every kind of source over a real socket', async () => {
    const bodies = [
      () => new AsterResponse().stream(chunks('gen-', encoder.encode('bytes'))),
      () => new AsterResponse().stream(Readable.from(['read', 'able'])),
      () => new AsterResponse().stream(new ReadableStream({ start(c) { c.enqueue(encoder.encode('web')); c.close() } })),
      () => new AsterResponse().stream(new Blob(['blob'], { type: 'text/plain' }))
    ]
    const expected = ['gen-bytes', 'readable', 'web', 'blob']
    let index = 0
    const url = await serve((output) => bodies[index++]!().toServerResponse(output))

    for (const text of expected) expect(await (await fetch(url)).text()).toBe(text)
  })

  test('a large stream respects backpressure and arrives complete', async () => {
    const chunk = new Uint8Array(64 * 1024).fill(97)
    const total = 160
    let produced = 0
    async function* big() {
      for (; produced < total; produced++) yield chunk
    }
    const outcomes: Array<Promise<unknown>> = []
    const url = await serve((output) => new AsterResponse().stream(big(), { length: chunk.length * total }).toServerResponse(output), outcomes)

    const sent = await fetch(url)
    expect(sent.headers.get('content-length')).toBe(String(chunk.length * total))
    const reader = sent.body!.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    // The producer does not run ahead of the consumer: backpressure holds the generator.
    expect(produced).toBeLessThan(total)

    let received = first.value!.byteLength
    for (let next = await reader.read(); !next.done; next = await reader.read()) received += next.value.byteLength
    expect(received).toBe(chunk.length * total)
    expect(await outcomes[0]).toBe('ok')
  })

  test('a source error after the headers rejects with ResponseStreamError', async () => {
    let open = () => {}
    const gate = new Promise<void>((resolve) => { open = resolve })
    async function* failing() {
      yield 'partial'
      await gate
      throw new Error('source failed')
    }
    const outcomes: Array<Promise<unknown>> = []
    const url = await serve((output) => new AsterResponse().stream(failing()).toServerResponse(output), outcomes)

    const sent = await fetch(url)
    expect(sent.status).toBe(200)
    const reader = sent.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('partial')
    open()
    await expect(reader.read()).rejects.toThrow()
    const outcome = await outcomes[0]
    expect(outcome).toBeInstanceOf(ResponseStreamError)
    expect((outcome as ResponseStreamError).aborted).toBe(false)
    expect((outcome as ResponseStreamError).cause).toEqual(expect.objectContaining({ message: 'source failed' }))
  })

  test('a client abort destroys the source and rejects as aborted', async () => {
    let cleaned = false
    async function* endless() {
      try {
        while (true) {
          // No timer: the pipeline and its backpressure set the pace.
          yield new Uint8Array(16 * 1024)
        }
      } finally {
        cleaned = true
      }
    }
    const outcomes: Array<Promise<unknown>> = []
    const url = await serve((output) => new AsterResponse().stream(endless()).toServerResponse(output), outcomes)

    const controller = new AbortController()
    const sent = await fetch(url, { signal: controller.signal })
    const reader = sent.body!.getReader()
    await reader.read()
    controller.abort()

    const outcome = await outcomes[0]
    expect(outcome).toBeInstanceOf(ResponseStreamError)
    expect((outcome as ResponseStreamError).aborted).toBe(true)
    expect(cleaned).toBe(true)
  })

  test('a null-body status or HEAD request ends without reading the stream', async () => {
    let reads = 0
    const make = () => new ReadableStream<Uint8Array>({ pull(c) { reads++; c.enqueue(encoder.encode('x')) } })
    const url = await serve((output) => {
      const response = new AsterResponse().stream(make())
      return (output.req.url === '/empty' ? response.status(204) : response).toServerResponse(output)
    })

    const empty = await fetch(`${url}/empty`)
    expect(empty.status).toBe(204)
    expect(await empty.text()).toBe('')

    const head = await fetch(url, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect(reads).toBeLessThanOrEqual(2)
  })
})
