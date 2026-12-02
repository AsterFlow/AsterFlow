import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import { createServer, type IncomingMessage, type Server } from 'http'
import type { AddressInfo } from 'net'
import { PassThrough } from 'stream'
import { createBunRequest } from '../packages/request/src/adapters/bun'
import { createExpressRequest } from '../packages/request/src/adapters/express'
import { createFastifyRequest } from '../packages/request/src/adapters/fastify'
import { createNodeRequest } from '../packages/request/src/adapters/node'
import type { BodyReadError } from '../packages/request/src/controllers/BodyReadError'
import { AsterRequest } from '../packages/request/src/controllers/Request'
import { IncomingBody } from '../packages/request/src/utils/IncomingBody'

const servers: Server[] = []

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    server.close()
  }
})

async function text(stream: ReadableStream<Uint8Array> | null): Promise<string | null> {
  return stream ? await new Response(stream).text() : null
}

/** Node server that runs `handler` per request; the response is the JSON it returns. */
async function nodeServer(handler: (request: IncomingMessage) => Promise<unknown>): Promise<string> {
  const server = createServer(async (request, output) => {
    try {
      output.end(JSON.stringify(await handler(request)))
    } catch (err) {
      output.statusCode = 500
      output.end(String(err))
    }
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

type Json = Record<string, unknown> & { ip?: string, stream?: string | null, body?: unknown }

const post = (url: string, body: string, type = 'application/json'): Promise<Json> =>
  fetch(url, { method: 'POST', body, headers: { 'content-type': type } }).then((res) => res.json() as Promise<Json>)

describe('Node request body stream', () => {
  test('getBodyStream() after getBody() replays the cached bytes', async () => {
    const url = await nodeServer(async (raw) => {
      const request = createNodeRequest(raw)
      const body = await request.getBody()
      return { body, again: await request.getBody(), stream: await text(request.getBodyStream()), twice: await text(request.getBodyStream()) }
    })
    expect(await post(url, '{"a":1}')).toEqual({ body: { a: 1 }, again: { a: 1 }, stream: '{"a":1}', twice: '{"a":1}' })
  })

  test('getBodyStream() while getBody() is still reading waits for the same bytes', async () => {
    const url = await nodeServer(async (raw) => {
      const request = createNodeRequest(raw)
      const pending = request.getBody()
      const stream = await text(request.getBodyStream())
      return { body: await pending, stream }
    })
    expect(await post(url, 'a=1&b=2', 'application/x-www-form-urlencoded')).toEqual({ body: { a: '1', b: '2' }, stream: 'a=1&b=2' })
  })

  test('getBodyStream() first claims the body; getBody() then rejects at once', async () => {
    const url = await nodeServer(async (raw) => {
      const request = createNodeRequest(raw)
      const stream = request.getBodyStream()
      const body = await Promise.resolve(request.getBody()).catch((err: Error) => err.message)
      return { body, stream: await text(stream), second: request.getBodyStream() }
    })
    expect(await post(url, 'raw text', 'text/plain')).toEqual({
      body: 'The request body was already taken by getBodyStream(); call getBody() before it', stream: 'raw text', second: null
    })
  })

  test('an ended request with nothing cached has no stream', async () => {
    const url = await nodeServer(async (raw) => {
      await new Promise<void>((resolve) => raw.resume().on('end', resolve))
      const request = createNodeRequest(raw)
      return { stream: request.getBodyStream(), body: await request.getBody() }
    })
    expect(await post(url, 'gone', 'text/plain')).toEqual({ stream: null, body: {} })
  })

  test('a failed body read rejects getBody() and errors the replay stream', async () => {
    const raw = new PassThrough() as unknown as IncomingMessage
    Object.assign(raw, { headers: { 'content-type': 'application/json' }, url: '/', method: 'POST' })
    const request = createNodeRequest(raw)
    const body = request.getBody()
    const stream = request.getBodyStream()
    ;(raw as unknown as PassThrough).destroy(new Error('socket hang up'))

    await expect(body).rejects.toMatchObject({ code: 'BODY_ABORTED', cause: { message: 'socket hang up' } })
    await expect(text(stream)).rejects.toMatchObject({ code: 'BODY_ABORTED' })
  })

  test('invalid JSON rejects with INVALID_BODY', async () => {
    const url = await nodeServer(async (raw) => {
      try {
        await createNodeRequest(raw).getBody()
        return 'parsed'
      } catch (err) {
        return { code: (err as BodyReadError).code, status: (err as BodyReadError).status }
      }
    })
    expect(await post(url, '{oops')).toEqual({ code: 'INVALID_BODY', status: 400 })
  })

  test('getIp() is the socket peer address', async () => {
    const url = await nodeServer(async (raw) => ({ ip: createNodeRequest(raw).getIp() }))
    expect(((await (await fetch(url)).json()) as Json).ip).toContain('127.0.0.1')
  })
})

describe('Bun request body stream', () => {
  test('getBodyStream() after getBody() replays the bytes', async () => {
    const request = createBunRequest(new Request('http://x/', { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } }))
    expect(await request.getBody()).toEqual({ a: 1 })
    expect(await text(request.getBodyStream())).toBe('{"a":1}')
  })

  test('a consumed body (bodyUsed) has no stream; a GET has none either', async () => {
    const raw = new Request('http://x/', { method: 'POST', body: 'x' })
    await raw.text()
    expect(createBunRequest(raw).getBodyStream()).toBeNull()
    expect(await createBunRequest(raw).getBody()).toEqual({})
    expect(createBunRequest(new Request('http://x/')).getBodyStream()).toBeNull()
  })

  test('a non-URL request url falls back to the raw value', () => {
    const fake = { url: 'not a url', method: 'GET', headers: new Headers() } as unknown as Request
    expect(createBunRequest(fake).getPathname()).toBe('not a url')
  })

  test('getIp() needs the server; without it the address is undefined', async () => {
    expect(createBunRequest(new Request('http://x/')).getIp()).toBeUndefined()

    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (raw, srv) => Response.json({ ip: createBunRequest(raw, AsterRequest, srv).getIp() }) })
    try {
      expect(((await (await fetch(server.url)).json()) as Json).ip).toContain('127.0.0.1')
    } finally {
      await server.stop(true)
    }
  })
})

describe('Express request body stream', () => {
  async function expressServer(app: express.Express): Promise<string> {
    app.all('/{*path}', async (req, res) => {
      const request = createExpressRequest(req)
      const stream = await text(request.getBodyStream())
      res.json({ stream, body: stream === null ? await request.getBody() : undefined, ip: request.getIp() })
    })
    const server = app.listen(0, '127.0.0.1')
    servers.push(server)
    await new Promise<void>((resolve) => server.once('listening', resolve))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }

  test('without a body parser the raw body streams', async () => {
    const url = await expressServer(express())
    const result = await post(url, '{"raw":true}')
    expect(result.stream).toBe('{"raw":true}')
    expect(result.ip).toContain('127.0.0.1')
  })

  test('after express.json() consumed the body the stream is null', async () => {
    const app = express()
    app.use(express.json())
    const url = await expressServer(app)
    expect(await post(url, '{"parsed":true}')).toEqual(expect.objectContaining({ stream: null, body: { parsed: true } }))
  })
})

describe('Fastify request body stream', () => {
  test('streams request.raw when a pass-through content parser is registered', async () => {
    const app = fastify()
    app.removeAllContentTypeParsers()
    app.addContentTypeParser('*', (_req, _payload, done) => done(null))
    app.post('/', async (req) => {
      const request = createFastifyRequest(req)
      return { stream: await text(request.getBodyStream()), ip: request.getIp() }
    })

    const result = await app.inject({ method: 'POST', url: '/', payload: 'streamed', headers: { 'content-type': 'text/plain' } })
    expect(result.json<Json>()).toEqual({ stream: 'streamed', ip: '127.0.0.1' })
    await app.close()
  })

  test('a body parsed by Fastify is not streamed again', async () => {
    const app = fastify()
    app.post('/', async (req) => ({ stream: createFastifyRequest(req).getBodyStream(), body: req.body }))
    const result = await app.inject({ method: 'POST', url: '/', payload: { a: 1 } })
    expect(result.json<Json>()).toEqual({ stream: null, body: { a: 1 } })
    await app.close()
  })

  test('a request without raw (structural mock) has no stream', () => {
    const request = createFastifyRequest({ headers: {}, url: '/', method: 'GET' } as never)
    expect(request.getBodyStream()).toBeNull()
  })
})

describe('AsterRequest defaults', () => {
  test('bases without getBodyStream/getIp return null/undefined', () => {
    const request = new AsterRequest(Object.create(null), {
      getBody: () => ({}),
      getHeaders: () => ({}),
      getMethod: () => 'GET',
      getPathname: () => '/'
    })
    expect(request.getBodyStream()).toBeNull()
    expect(request.getIp()).toBeUndefined()
  })

  test('IncomingBody refuses a message that is already being read', () => {
    const raw = new PassThrough()
    raw.on('data', () => {})
    raw.write('x')
    expect(IncomingBody.isConsumed(raw as unknown as IncomingMessage)).toBe(true)
  })
})
