import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { Readable } from 'node:stream'
import { AsterResponse } from '../../../../packages/response/src/controllers/Response'
import { Runtime } from '../../../../core/src/index'
import { AsterRequest } from '../../../../packages/request/src/controllers/Request'
import { standalone } from '../../../helpers/runtime'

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
  getTarget: () => '/'
}

function nodeAdapter() {
  return standalone('node')
}

/** Response the adapter sends when `onRequest` throws `thrown`. */
function fallback(thrown: unknown): Promise<AsterResponse | undefined> {
  const adapter = nodeAdapter()
  adapter.onRequest = () => { throw thrown }
  return adapter.dispatch(new AsterRequest<Runtime.Node>(Object.create(null), base), (response) => response)
}

describe('the standardized 500', () => {
  test('a thrown AsterResponse is the response', async () => {
    const response = new AsterResponse().success({ ok: true })
    expect(await fallback(response)).toBe(response)
  })

  test('maps an Error to a 500 response with the reason outside production', async () => {
    process.env.NODE_ENV = 'development'
    const response = await fallback(new Error('boom'))
    expect(response?.getStatus()).toBe(500)
    expect(response?.body).toEqual({
      error: 'INTERNAL_SERVER_ERROR',
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
      details: { reason: 'boom' }
    })
    expect(errorSpy).toHaveBeenCalled()
  })

  test('maps a non-Error value to a 500 response', async () => {
    process.env.NODE_ENV = 'development'
    const response = await fallback('boom')
    expect(response?.getStatus()).toBe(500)
    expect(response?.body).toEqual(expect.objectContaining({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
      details: { reason: 'boom' }
    }))
  })

  test('does not leak the error message in production', async () => {
    process.env.NODE_ENV = 'production'
    const response = await fallback(new Error('secret'))
    expect(response?.body).toEqual({
      error: 'INTERNAL_SERVER_ERROR',
      code: 'INTERNAL_ERROR',
      message: 'Internal server error'
    })
  })
})

describe('Adapter.dispatch', () => {
  const request = new AsterRequest<Runtime.Node>(Object.create(null), base)

  const identity = (response: AsterResponse) => response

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
    adapter.onSend = (_request, response) => response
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
