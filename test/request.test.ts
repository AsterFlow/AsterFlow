import { describe, expect, test } from 'bun:test'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { AsterRequest } from '../packages/request/src/controllers/Request'
import { createBunRequest } from '../packages/request/src/adapters/bun'
import { createExpressRequest } from '../packages/request/src/adapters/express'
import { createFastifyRequest } from '../packages/request/src/adapters/fastify'
import { createNodeRequest } from '../packages/request/src/adapters/node'

const base = {
  getBody: () => 'base-body',
  getHeaders: () => ({ 'content-type': 'text/plain' }),
  getMethod: () => 'PUT',
  getPathname: () => '/base'
}

function nodeRequest(body: string, headers: Record<string, string>, method = 'POST', url = '/node'): IncomingMessage {
  const request = new IncomingMessage(new Socket())
  Object.assign(request, { headers, method, url })
  request.push(body)
  request.push(null)
  return request
}

describe('AsterRequest', () => {
  test('delegates to the base implementation and extends', () => {
    const request = new AsterRequest(new IncomingMessage(new Socket()), base)

    expect(request.getBody()).toBe('base-body')
    expect(request.getHeaders()).toEqual({ 'content-type': 'text/plain' })
    expect(request.getMethod()).toBe('PUT')
    expect(request.getPathname()).toBe('/base')
    expect(request.url.getPathname()).toBe('/base')

    const extended = request.extend({ user: 'me' })
    expect(extended.user).toBe('me')
    expect(extended.getPathname()).toBe('/base')
  })
})

describe('Bun request adapter', () => {
  test('reads JSON, caches the body and exposes metadata', async () => {
    const raw = new Request('http://localhost/users?x=1', {
      method: 'post',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Aster' })
    })
    const request = createBunRequest(raw)

    expect(await request.getBody()).toEqual({ name: 'Aster' })
    expect(await request.getBody()).toEqual({ name: 'Aster' })
    expect(request.getHeaders()['content-type']).toBe('application/json')
    expect(request.getPathname()).toBe('/users?x=1')
    expect(request.getMethod()).toBe('POST')
  })

  test('falls back to text for non-JSON bodies', async () => {
    const raw = new Request('http://localhost/', { method: 'POST', body: 'hello' })
    const request = createBunRequest(raw)
    expect(await request.getBody()).toBe('hello')
  })

  test('returns an empty object for an empty body', async () => {
    const request = createBunRequest(new Request('http://localhost/'))
    expect(await request.getBody()).toEqual({})
  })

  test('fails with a clear error when the body was already consumed', async () => {
    const raw = new Request('http://localhost/', { method: 'POST', body: 'hello' })
    await raw.text()
    await expect(createBunRequest(raw).getBody()).rejects.toThrow('[BunAdapter] Failed to read request body')
  })

  test('rejects a missing request', () => {
    // @ts-expect-error - runtime validation for a missing request
    expect(() => createBunRequest(undefined)).toThrow()
  })
})

describe('Express request adapter', () => {
  test('reads body and headers', async () => {
    const raw = {
      body: { name: 'Aster' },
      headers: { 'x-test': 'yes', 'x-list': ['a', 'b'] },
      originalUrl: '/express',
      method: 'post'
    }
    // @ts-expect-error - minimal structural mock of ExpressRequest
    const request = createExpressRequest(raw)

    expect(await request.getBody()).toEqual({ name: 'Aster' })
    expect(request.getHeaders()).toEqual({ 'x-test': 'yes', 'x-list': 'a, b' })
    expect(request.getPathname()).toBe('/express')
    expect(request.getMethod()).toBe('POST')
  })

  test('defaults to empty object and URL', async () => {
    // @ts-expect-error - minimal structural mock of ExpressRequest
    const request = createExpressRequest({ headers: {}, method: 'get' })
    expect(await request.getBody()).toEqual({})
    expect(request.getPathname()).toBe('/')
  })

  test('rejects a missing request', () => {
    // @ts-expect-error - runtime validation for a missing request
    expect(() => createExpressRequest(undefined)).toThrow()
  })
})

describe('Fastify request adapter', () => {
  test('reads body, headers and metadata', async () => {
    const raw = {
      body: { name: 'Aster' },
      headers: { 'x-test': 'yes', 'x-list': ['a', 'b'], missing: undefined },
      url: '/fastify',
      method: 'post'
    }
    // @ts-expect-error - minimal structural mock of FastifyRequest
    const request = createFastifyRequest(raw)

    expect(await request.getBody()).toEqual({ name: 'Aster' })
    expect(request.getHeaders()).toEqual({ 'x-test': 'yes', 'x-list': 'a, b' })
    expect(request.getPathname()).toBe('/fastify')
    expect(request.getMethod()).toBe('POST')
  })

  test('rejects a missing request', () => {
    // @ts-expect-error - runtime validation for a missing request
    expect(() => createFastifyRequest(undefined)).toThrow()
  })
})

describe('Node request adapter', () => {
  test('reads JSON body and metadata', async () => {
    const request = createNodeRequest(nodeRequest(
      JSON.stringify({ name: 'Aster' }),
      { 'content-type': 'application/json', 'x-test': 'yes' }
    ))

    expect(await request.getBody()).toEqual({ name: 'Aster' })
    expect(request.getHeaders()).toEqual({ 'content-type': 'application/json', 'x-test': 'yes' })
    expect(request.getPathname()).toBe('/node')
    expect(request.getMethod()).toBe('POST')
  })

  test('reads urlencoded and plain bodies', async () => {
    const formRequest = createNodeRequest(nodeRequest(
      'a=1&b=2',
      { 'content-type': 'application/x-www-form-urlencoded' }
    ))
    expect(await formRequest.getBody()).toEqual({ a: '1', b: '2' })

    const plainRequest = createNodeRequest(nodeRequest('hello', {}))
    expect(await plainRequest.getBody()).toBe('hello')
  })

  test('returns empty object when the stream is already consumed', async () => {
    const raw = new IncomingMessage(new Socket())
    Object.defineProperty(raw, 'readableEnded', { value: true })
    const request = createNodeRequest(raw)
    expect(await request.getBody()).toEqual({})
  })

  test('rejects a missing request', () => {
    // @ts-expect-error - runtime validation for a missing request
    expect(() => createNodeRequest(undefined)).toThrow()
  })
})

describe('HeaderMap.flatten', () => {
  test('lowercases keys, joins arrays and drops undefined', async () => {
    const { HeaderMap } = await import('../packages/request/src/utils/headers')
    expect(HeaderMap.flatten({ 'X-A': 'a', 'set-cookie': ['1', '2'], 'x-none': undefined })).toEqual({ 'x-a': 'a', 'set-cookie': '1, 2' })
  })
})
