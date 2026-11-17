import { afterEach, describe, expect, spyOn, test } from 'bun:test'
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

describe('fastify adapter', () => {
  test('converts the missing-handler response to a Web Response', async () => {
    const routes: Array<(request: unknown) => Promise<unknown>> = []
    const instance = {
      all: (_path: string, handler: (request: unknown) => Promise<unknown>) => routes.push(handler),
      listen: async () => 'http://localhost:0'
    }
    const previous = fastify.onRequest
    fastify.onRequest = undefined

    try {
      // @ts-expect-error - minimal structural mock of FastifyInstance
      await fastify.listen(instance, {}, () => {})
      const result = await routes[0]!({ headers: {}, url: '/', method: 'GET' })

      expect(result).toBeInstanceOf(Response)
      if (result instanceof Response) {
        expect(result.status).toBe(500)
        expect(await result.json()).toEqual(expect.objectContaining({ code: 'INTERNAL_ERROR' }))
      }
    } finally {
      fastify.onRequest = previous
    }
  })
})
