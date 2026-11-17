import {
  AsterResponse,
  errorBody,
  isAsterResponse,
  HttpErrorBody,
  sniffContentType,
  type ErrorBody,
  type ErrorLabel
} from '@asterflow/response'
import { describe, expect, test } from 'tstyche'

describe('AsterResponse', () => {
  test('status helpers preserve the exact status', () => {
    const response = new AsterResponse()

    expect(response.success({}).getStatus()).type.toBe<200>()
    expect(response.created({}).getStatus()).type.toBe<201>()
    expect(response.noContent({}).getStatus()).type.toBe<204>()
    expect(response.badRequest({}).getStatus()).type.toBe<400>()
    expect(response.unauthorized({}).getStatus()).type.toBe<401>()
    expect(response.forbidden({}).getStatus()).type.toBe<403>()
    expect(response.notFound({}).getStatus()).type.toBe<404>()
    expect(response.tooManyRequests({}).getStatus()).type.toBe<429>()
    expect(response.validationError({}).getStatus()).type.toBe<422>()
    expect(response.internalServerError({}).getStatus()).type.toBe<500>()
    expect(response.serviceUnavailable({}).getStatus()).type.toBe<503>()
  })

  test('getStatus narrows with status helpers', () => {
    expect(new AsterResponse().success({}).getStatus()).type.toBe<200>()
    expect(new AsterResponse().created({}).getStatus()).type.toBe<201>()
  })

  test('setHeader and setCookie update the context type', () => {
    const header = new AsterResponse().setHeader('X-Test', 'yes')
    expect(header.context.header['X-Test']).type.toBe<'yes'>()

    const cookie = new AsterResponse().setCookie('session', 'abc')
    expect(cookie.context.cookies.session).type.toBe<'abc'>()
  })

  test('file keeps the binary data and content type', () => {
    const response = new AsterResponse().file(new Uint8Array(), 'image/png')
    expect(response.context.header['Content-Type']).type.toBe<string>()
    expect(response.body).type.toBe<unknown>()
  })

  test('json sets the JSON content type', () => {
    const response = new AsterResponse().json({ ok: true })
    expect(response.context.header['Content-Type']).type.toBe<'application/json'>()
  })

  test('isAsterResponse is a type guard', () => {
    const value: unknown = {}

    if (isAsterResponse(value)) {
      expect(value).type.toBeAssignableTo<AsterResponse>()
    }
  })
})

describe('error helpers', () => {
  test('errorBody returns ErrorBody', () => {
    expect(errorBody(400, 'CODE', 'message')).type.toBe<ErrorBody>()
    expect(errorBody(400, 'CODE', 'message', { field: 'a' })).type.toBe<ErrorBody>()
  })

  test('HttpErrorBody.internal returns ErrorBody for any thrown value', () => {
    expect(HttpErrorBody.internal(new Error('boom'))).type.toBe<ErrorBody>()
    expect(HttpErrorBody.internal).type.toBeCallableWith('anything')
  })

  test('HttpErrorBody.label returns a canonical ErrorLabel', () => {
    expect(HttpErrorBody.label(400)).type.toBeAssignableTo<ErrorLabel>()
    expect(HttpErrorBody.label(599)).type.toBeAssignableTo<ErrorLabel>()
  })
})

describe('sniffContentType', () => {
  test('returns string or undefined', () => {
    expect(sniffContentType(new Uint8Array())).type.toBe<string | undefined>()
  })
})

describe('custom responder body map', () => {
  test('success body follows the status map', () => {
    type Custom = { 200: { ok: boolean }, 201: { id: number } }
    const response = new AsterResponse<Custom>()

    response.success({ ok: true })
    // @ts-expect-error - 200 expects { ok: boolean }
    response.success({ id: 1 })

    new AsterResponse<Custom, Custom, 200>({ code: 200, data: { ok: true } })
    // @ts-expect-error - data must match code 200
    new AsterResponse<Custom, Custom, 200>({ code: 200, data: { id: 1 } })
  })
})

describe('body replacement and transport options', () => {
  test('replaceBody() keeps the response type; toResponse() takes the request method', () => {
    const response = new AsterResponse().success({ ok: true })

    expect(response.replaceBody('text')).type.toBe<typeof response>()
    expect(response.replaceBody(new Uint8Array(), { contentType: 'text/plain', length: 0 })).type.toBe<typeof response>()
    expect(response.toResponse({ method: 'HEAD' })).type.toBe<Response>()
    expect(response.toResponse()).type.toBe<Response>()
    // @ts-expect-error - only streams, strings and bytes are bodies
    response.replaceBody(42)
  })
})
