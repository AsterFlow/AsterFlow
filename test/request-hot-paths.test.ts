import { describe, expect, test } from 'bun:test'
import { createServer, IncomingMessage, request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { Socket, type AddressInfo } from 'node:net'
import { Analyze } from 'url-ast'
import { AsterRequest } from '../packages/request/src/controllers/Request'
import { createBunRequest } from '../packages/request/src/adapters/bun'
import { createNodeRequest } from '../packages/request/src/adapters/node'
import { HeaderMap } from '../packages/request/src/utils/headers'
import type { RequestAbstract } from '../packages/request/src/types/request'

/** Base that counts `getPathname()` calls. */
function countingBase(target: string): RequestAbstract & { calls: number } {
  const base = {
    calls: 0,
    getBody: () => ({}),
    getHeaders: () => ({ 'x-a': '1' }),
    getMethod: () => 'GET',
    getPathname: () => { base.calls++; return target }
  }
  return base
}

describe('AsterRequest hot paths', () => {
  test('url is parsed lazily, once, and can be replaced', () => {
    const base = countingBase('/users/42?page=2#frag')
    const request = new AsterRequest(null as never, base)
    expect(base.calls).toBe(0)
    expect(request.url.getPathname()).toBe('/users/42')
    expect(request.getPath()).toBe('/users/42')
    expect(request.getPath()).toBe('/users/42')
    expect(request.getSearch()).toBe('?page=2')
    expect(request.getPathname()).toBe('/users/42?page=2#frag')
    expect(base.calls).toBe(1)
    const replaced = new Analyze('/other')
    request.url = replaced
    expect(request.url).toBe(replaced)
  })

  test('getHeader reads one header case-insensitively', () => {
    const request = new AsterRequest(null as never, countingBase('/'))
    expect(request.getHeader('X-A')).toBe('1')
    expect(request.getHeader('missing')).toBeUndefined()
  })
})

describe('Bun adapter hot paths', () => {
  test('target slice drops the fragment and keeps the query', () => {
    expect(createBunRequest(new Request('http://h:8080/a/b?x=1&y=//z#frag')).getPathname()).toBe('/a/b?x=1&y=//z')
    expect(createBunRequest(new Request('http://h')).getPathname()).toBe('/')
  })

  test('anything but an http(s) URL is the target as it is', () => {
    const opaque = { url: 'data:text/plain,hi', method: 'GET', headers: new Headers(), body: null } as unknown as Request
    expect(createBunRequest(opaque).getPathname()).toBe('data:text/plain,hi')
    const broken = { url: '', method: '', headers: new Headers(), body: null } as unknown as Request
    expect(createBunRequest(broken).getPathname()).toBe('/')
    expect(createBunRequest(broken).getMethod()).toBe('GET')
    const invalid = { url: 'not a url', method: 'GET', headers: new Headers(), body: null } as unknown as Request
    expect(createBunRequest(invalid).getPathname()).toBe('not a url')
  })

  test('getHeaders lowercases names and joins set-cookie', () => {
    const headers = new Headers([['Set-Cookie', 'a=1'], ['set-cookie', 'b=2'], ['X-Mixed', 'v']])
    const request = createBunRequest(new Request('http://h/', { headers }))
    expect(request.getHeaders()).toEqual({ 'set-cookie': 'a=1, b=2', 'x-mixed': 'v' })
    expect(request.getHeader('Set-Cookie')).toBe('a=1, b=2')
  })

  test('standard Headers without the Bun toJSON() extension give the same map and body', async () => {
    const headers = new Headers([['Set-Cookie', 'a=1'], ['set-cookie', 'b=2'], ['X-Mixed', 'v'], ['x-mixed', 'w'], ['content-type', 'application/json']])
    const native = new Request('http://h/', { method: 'POST', body: '{"a":1}', headers })
    const expected = createBunRequest(native).getHeaders()
    // What Node's `Request` exposes: the standard methods only.
    Object.defineProperty(native.headers, 'toJSON', { value: undefined })
    const request = createBunRequest(native)
    expect(request.getHeaders()).toEqual(expected)
    expect(request.getHeaders()).toEqual({ 'set-cookie': 'a=1, b=2', 'x-mixed': 'v, w', 'content-type': 'application/json' })
    expect(await request.getBody()).toEqual({ a: 1 })
    expect(HeaderMap.fromFetch(new Headers())).toEqual({})
  })

  test('getBody short-circuits a missing or zero-length body', async () => {
    const get = createBunRequest(new Request('http://h/'))
    expect(await get.getBody()).toEqual({})
    expect(await get.getBody({ maxBytes: 1 })).toEqual({})
    const empty = createBunRequest(new Request('http://h/', { method: 'POST', body: '', headers: { 'content-length': '0' } }))
    expect(await empty.getBody()).toEqual({})
    // The stream stays untouched for a later reader.
    expect(empty.getBodyStream()).not.toBeNull()
    const json = createBunRequest(new Request('http://h/', { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } }))
    expect(await json.getBody()).toEqual({ a: 1 })
  })
})

describe('Node adapter hot paths', () => {
  test('HeaderMap.flatten lowercases, joins arrays and drops undefined', () => {
    expect(HeaderMap.flatten({ 'X-A': '1', b: ['2', '3'], c: undefined })).toEqual({ 'x-a': '1', b: '2, 3' })
  })

  test('getMethod uppercases once', () => {
    const raw = { url: '/', method: 'patch', headers: {} }
    const request = createNodeRequest(raw as never)
    expect(request.getMethod()).toBe('PATCH')
    raw.method = 'get'
    expect(request.getMethod()).toBe('PATCH')
  })

  /** HTTP/1.1 message as the parser builds it, before any body byte. */
  function incoming(headers: IncomingHttpHeaders): IncomingMessage {
    const message = new IncomingMessage(new Socket())
    message.httpVersionMajor = 1
    message.httpVersionMinor = 1
    Object.assign(message, { method: 'POST', url: '/', headers })
    return message
  }

  test.each([{}, { 'content-length': '0' }])('getBody resolves a bodyless request without touching the stream (%p)', async (headers) => {
    const message = incoming(headers)
    const request = createNodeRequest(message)
    expect(request['base'].getBodySize?.()).toBeUndefined()
    expect(await request.getBody({ maxBytes: 1 })).toEqual({})
    expect(await request.getBody()).toEqual({})
    expect(request['base'].getBodySize?.()).toBe(0)
    expect(message.listenerCount('data')).toBe(0)
    expect(await new Response(request.getBodyStream()).text()).toBe('')

    const json = createNodeRequest(incoming({ ...headers, 'content-type': 'application/json' }))
    expect(await json.getBody()).toEqual({})
  })

  test('getBody still waits for announced bodies and structural messages, and honors a claimed stream', async () => {
    for (const headers of [{ 'content-length': '2' }, { 'transfer-encoding': 'chunked' }, { 'content-length': '0', 'transfer-encoding': 'chunked' }]) {
      const message = incoming(headers)
      const request = createNodeRequest(message)
      const body = request.getBody()
      message.push('ok')
      message.push(null)
      expect(await body).toBe('ok')
      expect(request['base'].getBodySize?.()).toBe(2)
    }
    const claimed = createNodeRequest(incoming({}))
    expect(claimed.getBodyStream()).not.toBeNull()
    // A bodyless request is {} whoever asks first.
    expect(await claimed.getBody()).toEqual({})
  })

  test('a keep-alive connection survives bodyless and full requests in turn', async () => {
    const seen: unknown[] = []
    const server = createServer(async (message, output) => {
      seen.push(await createNodeRequest(message).getBody())
      output.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const send = (method: string, body?: string) => new Promise<void>((resolve, reject) => {
      const req = httpRequest({ port, host: '127.0.0.1', method, headers: { 'content-type': 'application/json' } }, (res) => res.resume().on('end', resolve))
      req.on('error', reject)
      req.end(body)
    })
    try {
      await send('GET')
      await send('POST', '{"a":1}')
      await send('DELETE')
      expect(seen).toEqual([{}, { a: 1 }, {}])
    } finally {
      server.close()
    }
  })
})
