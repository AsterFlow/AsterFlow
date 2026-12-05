import { describe, expect, test } from 'bun:test'
import {
  ASTER_RESPONSE_MARKER,
  AsterResponse,
  isAsterResponse
} from '../../../packages/response/src/controllers/Response'
import { HttpErrorBody } from '../../../packages/response/src/utils/HttpErrorBody'
import { sniffContentType } from '../../../packages/response/src/utils/sniffContentType'

describe('AsterResponse', () => {
  test('status, code, send and getStatus', () => {
    const response = new AsterResponse()
    expect(response.getStatus()).toBe(200)
    response.status(201)
    expect(response.getStatus()).toBe(201)
    response.code(202)
    expect(response.getStatus()).toBe(202)
    expect(response.send({ ok: true }).body).toEqual({ ok: true })
  })

  test('json sets Content-Type', () => {
    const response = new AsterResponse().json({ ok: true })
    expect(response.context.header['Content-Type']).toBe('application/json')
    expect(response.body).toEqual({ ok: true })
  })

  test('file sends bytes and detects the content type', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const response = new AsterResponse().file(png)
    expect(response.body).toBe(png)
    expect(response.context.header['Content-Type']).toBe('image/png')

    const explicit = new AsterResponse().file(png, 'image/custom')
    expect(explicit.context.header['Content-Type']).toBe('image/custom')
  })

  test('status helpers cover all shortcuts', () => {
    const response = new AsterResponse()
    expect(response.success({}).getStatus()).toBe(200)
    expect(response.created({}).getStatus()).toBe(201)
    expect(response.noContent({}).getStatus()).toBe(204)
    expect(response.badRequest({}).getStatus()).toBe(400)
    expect(response.unauthorized({}).getStatus()).toBe(401)
    expect(response.forbidden({}).getStatus()).toBe(403)
    expect(response.notFound({}).getStatus()).toBe(404)
    expect(response.tooManyRequests({}).getStatus()).toBe(429)
    expect(response.serviceUnavailable({}).getStatus()).toBe(503)
    expect(response.validationError({}).getStatus()).toBe(422)
    expect(response.internalServerError({}).getStatus()).toBe(500)
  })

  test('setHeader and setCookie update context', () => {
    const response = new AsterResponse()
      .setHeader('X-Test', 'yes')
      .setCookie('session', 'abc')

    expect(response.context.header['X-Test']).toBe('yes')
    expect(response.context.cookies.session).toBe('abc')
  })

  test('toResponse converts to a Web Response', async () => {
    const json = new AsterResponse().json({ ok: true }).toResponse()
    expect(json.status).toBe(200)
    expect(await json.text()).toBe('{"ok":true}')

    const text = new AsterResponse().send({ ok: true }).toResponse()
    expect(text.headers.get('Content-Type')).toBe('application/json')

    const array = new AsterResponse().send([1, 2]).toResponse()
    expect(array.headers.get('Content-Type')).toBe('application/json')
    expect(await array.text()).toBe('[1,2]')

    const plain = new AsterResponse().setCookie('a', '1').send('hi').toResponse()
    expect(plain.headers.get('Content-Type')).toBe('text/plain')
    expect(plain.headers.get('Set-Cookie')).toBe('a=1')
    expect(await plain.text()).toBe('hi')
  })

  test('binary bodies are sent as raw bytes', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    const response = new AsterResponse().send(bytes).toResponse()
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
  })

  test('toServerResponse writes headers and body', () => {
    const calls: Array<[number, unknown]> = []
    const body: unknown[] = []
    const output = {
      writeHead: (status: number, headers: unknown) => calls.push([status, headers]),
      end: (data: unknown) => body.push(data)
    }

    // @ts-expect-error - minimal ServerResponse mock
    new AsterResponse().success({ ok: true }).toServerResponse(output)
    expect(calls[0]).toEqual([200, { 'content-type': 'application/json' }])
    expect(body[0]).toBe('{"ok":true}')

    const bytes = new Uint8Array([1, 2, 3])
    // @ts-expect-error - minimal ServerResponse mock
    new AsterResponse().file(bytes, 'image/custom').toServerResponse(output)
    expect(calls[1]).toEqual([200, { 'content-type': 'image/custom' }])
    expect(body[1]).toBe(bytes)
  })

  test('toServerResponse keeps every Set-Cookie', () => {
    const heads: Array<Record<string, unknown>> = []
    const output = { writeHead: (_status: number, headers: Record<string, unknown>) => heads.push(headers), end: () => {} }

    // @ts-expect-error - minimal ServerResponse mock
    new AsterResponse().setCookie('a', '1').setCookie('b', '2').success({ ok: true }).toServerResponse(output)
    expect(heads[0]?.['set-cookie']).toEqual([expect.stringContaining('a=1'), expect.stringContaining('b=2')])
  })

  test('isAsterResponse and marker', () => {
    const response = new AsterResponse()
    expect(response[ASTER_RESPONSE_MARKER]).toBe(true)
    expect(isAsterResponse(response)).toBe(true)
    expect(isAsterResponse(null)).toBe(false)
    expect(isAsterResponse({})).toBe(false)
    expect(isAsterResponse({ [ASTER_RESPONSE_MARKER]: 'yes' })).toBe(false)
  })

  test('create returns a response instance', () => {
    expect(AsterResponse.create()).toBeInstanceOf(AsterResponse)
  })
})

describe('HttpErrorBody.create', () => {
  test('builds the canonical body with and without details', () => {
    expect(HttpErrorBody.create(404, 'NOT_FOUND', 'missing')).toEqual({
      error: 'NOT_FOUND',
      code: 'NOT_FOUND',
      message: 'missing'
    })
    expect(HttpErrorBody.create(415, 'INVALID_MIME_TYPE', 'bad', { field: 'a' })).toEqual({
      error: 'UNSUPPORTED_MEDIA_TYPE',
      code: 'INVALID_MIME_TYPE',
      message: 'bad',
      details: { field: 'a' }
    })
  })

  test('falls back to HTTP_<status>', () => {
    expect(HttpErrorBody.label(599)).toBe('HTTP_599')
  })

  test('HttpErrorBody.internal hides the reason only in production', () => {
    const env = process.env.NODE_ENV
    try {
      process.env.NODE_ENV = 'development'
      expect(HttpErrorBody.internal(new Error('boom'))).toEqual({
        error: 'INTERNAL_SERVER_ERROR',
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        details: { reason: 'boom' }
      })
      expect(HttpErrorBody.internal(42).details).toEqual({ reason: '42' })

      process.env.NODE_ENV = 'production'
      expect(HttpErrorBody.internal(new Error('boom'))).toEqual({
        error: 'INTERNAL_SERVER_ERROR',
        code: 'INTERNAL_ERROR',
        message: 'Internal server error'
      })
    } finally {
      process.env.NODE_ENV = env
    }
  })
})

describe('sniffContentType', () => {
  test.each([
    [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png'],
    [new Uint8Array([0xff, 0xd8, 0xff]), 'image/jpeg'],
    [new Uint8Array([0x47, 0x49, 0x46, 0x38]), 'image/gif'],
    [new Uint8Array([0x25, 0x50, 0x44, 0x46]), 'application/pdf'],
    [new Uint8Array([0x42, 0x4d]), 'image/bmp'],
    [new Uint8Array([0x00, 0x00, 0x01, 0x00]), 'image/x-icon'],
    [new Uint8Array([0x1f, 0x8b]), 'application/gzip'],
    [new Uint8Array([0x50, 0x4b, 0x03, 0x04]), 'application/zip'],
    [new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), 'image/webp']
  ])('detects %s', (data, expected) => {
    expect(sniffContentType(data)).toBe(expected)
  })

  test('returns undefined for unknown or short data', () => {
    expect(sniffContentType(new Uint8Array([1, 2, 3]))).toBeUndefined()
    expect(sniffContentType(new Uint8Array([0x52, 0x49]))).toBeUndefined()
  })
})

describe('error labels for 499/503', () => {
  test('503 and 499 have canonical labels and serviceUnavailable() sets 503', () => {
    expect(HttpErrorBody.create(503, 'STORE_DOWN', 'x').error).toBe('SERVICE_UNAVAILABLE')
    expect(HttpErrorBody.create(499, 'GONE', 'x').error).toBe('CLIENT_CLOSED_REQUEST')
    expect(new AsterResponse().serviceUnavailable({}).getStatus()).toBe(503)
  })
})
