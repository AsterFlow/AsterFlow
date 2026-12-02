import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import createFastify from 'fastify'
import { Readable } from 'node:stream'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { Adapter } from '../packages/adapter/src/controllers/Adapter'
import fastify from '../packages/adapter/src/adapters/fastify'
import { Runtime } from '../packages/adapter/src/types/adapter'
import { AdapterErrors } from '../packages/adapter/src/utils/errorHandler'
import { AsterRequest } from '../packages/request/src/controllers/Request'

const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
const NODE_ENV = process.env.NODE_ENV

afterEach(() => {
  errorSpy.mockClear()
  process.env.NODE_ENV = NODE_ENV
})

const base = {
  getBody: () => ({}),
  getHeaders: () => ({}),
  getMethod: () => 'GET',
  getPathname: () => '/'
}

function nodeAdapter() {
  return new Adapter({ runtime: Runtime.Node, listen: () => {} })
}

describe('AdapterErrors.toResponse', () => {
  test('passes an existing AsterResponse through', () => {
    const response = new AsterResponse().success({ ok: true })
    expect(AdapterErrors.toResponse(response)).toBe(response)
  })

  test('maps an Error to a 500 response with the reason outside production', () => {
    process.env.NODE_ENV = 'development'
    const response = AdapterErrors.toResponse(new Error('boom'))
    expect(response.getStatus()).toBe(500)
    expect(response.body).toEqual({
      error: 'INTERNAL_SERVER_ERROR',
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
      details: { reason: 'boom' }
    })
    expect(errorSpy).toHaveBeenCalled()
  })

  test('maps a non-Error value to a 500 response', () => {
    process.env.NODE_ENV = 'development'
    const response = AdapterErrors.toResponse('boom')
    expect(response.getStatus()).toBe(500)
    expect(response.body).toEqual(expect.objectContaining({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
      details: { reason: 'boom' }
    }))
  })

  test('does not leak the error message in production', () => {
    process.env.NODE_ENV = 'production'
    const response = AdapterErrors.toResponse(new Error('secret'))
    expect(response.body).toEqual({
      error: 'INTERNAL_SERVER_ERROR',
      code: 'INTERNAL_ERROR',
      message: 'Internal server error'
    })
  })
})

describe('AdapterErrors.missingHandler', () => {
  test('returns the configuration error response', () => {
    const response = AdapterErrors.missingHandler()
    expect(response.getStatus()).toBe(500)
    expect(response.body).toEqual(expect.objectContaining({
      error: 'INTERNAL_SERVER_ERROR',
      code: 'INTERNAL_ERROR'
    }))
  })
})

describe('Adapter.dispatch', () => {
  const request = new AsterRequest<Runtime.Node>(Object.create(null), base)

  const identity = (response: AsterResponse) => response

  test('answers 500 without an onRequest handler', async () => {
    const response = await nodeAdapter().dispatch(request, identity)
    expect(response?.getStatus()).toBe(500)
  })

  test('returns the handler response with a fresh AsterResponse', async () => {
    const adapter = nodeAdapter()
    adapter.onRequest = (_request, response) => response.success({ ok: true })

    const response = await adapter.dispatch(request, identity)
    expect(response?.getStatus()).toBe(200)
    expect(response?.body).toEqual({ ok: true })
  })

  test('turns a thrown error into the standardized 500', async () => {
    const adapter = nodeAdapter()
    adapter.onRequest = async () => { throw new Error('boom') }

    const response = await adapter.dispatch(request, identity)
    expect(response?.getStatus()).toBe(500)
    expect(response?.body).toEqual(expect.objectContaining({ code: 'INTERNAL_ERROR' }))
  })

  test('a serialization failure also falls back to the standardized 500', async () => {
    const adapter = nodeAdapter()
    adapter.onRequest = (_request, response) => response.success({ big: 1n })

    const sent = await adapter.dispatch(request, (response) => response.toResponse())
    expect(sent?.status).toBe(500)
    expect(await sent?.json()).toEqual(expect.objectContaining({ code: 'INTERNAL_ERROR' }))
  })
})

describe('AdapterErrors.fromFramework', () => {
  test('keeps a 4xx in the official format, without the framework message', () => {
    const limit = AdapterErrors.fromFramework(Object.assign(new Error('secret'), { statusCode: 413 }))
    expect([limit.getStatus(), limit.body]).toEqual([413, { error: 'PAYLOAD_TOO_LARGE', code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' }])
    const media = AdapterErrors.fromFramework({ status: 415 })
    expect([media.getStatus(), media.body]).toEqual([415, expect.objectContaining({ code: 'UNSUPPORTED_MEDIA_TYPE' })])
  })

  test('anything else is the standard 500, and an AsterResponse passes through', () => {
    const response = new AsterResponse().success('ok')
    expect(AdapterErrors.fromFramework(response)).toBe(response)
    for (const thrown of ['boom', null, new Error('boom'), { status: 200 }]) expect(AdapterErrors.fromFramework(thrown).getStatus()).toBe(500)
  })
})

describe('fastify adapter', () => {
  test('answers 500 without an onRequest handler', async () => {
    const adapter: typeof fastify = Object.create(fastify)
    adapter.onRequest = undefined
    const instance = createFastify()
    await adapter.listen(instance, { port: 0 })
    const response = await instance.inject('/')
    expect(response.statusCode).toBe(500)
    expect(response.json()).toEqual(expect.objectContaining({ code: 'INTERNAL_ERROR' }))
    await adapter.close({ force: true })
  })
})

describe('a stream that is not sent', () => {
  const request = new AsterRequest<Runtime.Node>(Object.create(null), base)

  test('is destroyed when onSend replaces the body or the response cannot be written', async () => {
    const replaced = Readable.from(['x'])
    const adapter = nodeAdapter()
    adapter.onRequest = (_request, response) => response.stream(replaced)
    adapter.onSend = () => new AsterResponse().success('other')
    await adapter.dispatch(request, (response) => response)
    expect(replaced.destroyed).toBe(true)

    const unsent = Readable.from(['x'])
    let attempts = 0
    adapter.onRequest = (_request, response) => response.stream(unsent)
    adapter.onSend = undefined
    const sent = await adapter.dispatch(request, (response) => {
      if (attempts++ === 0) throw new Error('invalid header')
      return response
    })
    expect(sent?.getStatus()).toBe(500)
    expect(unsent.destroyed).toBe(true)
  })

  test('is kept when onSend wraps it in another stream', async () => {
    const source = Readable.from(['x'])
    const adapter = nodeAdapter()
    adapter.onRequest = (_request, response) => response.stream(source)
    adapter.onSend = () => new AsterResponse().stream(Readable.from(source))
    await adapter.dispatch(request, (response) => response)
    expect(source.destroyed).toBe(false)
  })
})
