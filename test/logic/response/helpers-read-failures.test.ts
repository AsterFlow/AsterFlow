import { afterEach, describe, expect, jest, test } from 'bun:test'
import type { IncomingMessage } from 'http'
import { PassThrough } from 'stream'
import { AsterResponse } from '../../../packages/response/src/controllers/Response'
import { ResponseStream } from '../../../packages/response/src/controllers/ResponseStream'
import { HttpErrorBody } from '../../../packages/response/src/utils/HttpErrorBody'
import { request as createBunRequest } from '../../../core/src/runtime/bun'
import { request as createNodeRequest } from '../../../core/src/runtime/node'


afterEach(() => {
  jest.useRealTimers()
})

function fakeMessage(headers: Record<string, string> = {}): IncomingMessage & PassThrough {
  return Object.assign(new PassThrough(), { headers, method: 'post', url: '/x', socket: {} }) as unknown as IncomingMessage & PassThrough
}

describe('AsterResponse status helpers', () => {
  test('every helper sets its status and keeps the body', () => {
    const cases: Array<[number, (response: AsterResponse) => AsterResponse]> = [
      [200, (r) => r.success({})],
      [201, (r) => r.created({})],
      [204, (r) => r.noContent({})],
      [400, (r) => r.badRequest({})],
      [401, (r) => r.unauthorized({})],
      [403, (r) => r.forbidden({})],
      [404, (r) => r.notFound({})],
      [422, (r) => r.validationError({})],
      [429, (r) => r.tooManyRequests({})],
      [500, (r) => r.internalServerError({})],
      [418, (r) => r.code(418 as never).send({} as never) as AsterResponse]
    ]
    for (const [status, apply] of cases) {
      const response = apply(new AsterResponse())
      expect(response.getStatus()).toBe(status as never)
      expect(response.body).toEqual({})
    }
  })

  test('setHeader and setCookie reach the outgoing response', () => {
    const response = new AsterResponse().setHeader('X-Tag', 'a').setCookie('sid', '1')
    const outgoing = response.serialize()
    expect(outgoing.headers.get('x-tag')).toBe('a')
    expect(response.context.cookies).toEqual({ sid: '1' })
  })
})

describe('HttpErrorBody', () => {
  test('create() builds the standard body', () => {
    expect(HttpErrorBody.create(401, 'INVALID_TOKEN', 'nope')).toEqual({ error: 'UNAUTHORIZED', code: 'INVALID_TOKEN', message: 'nope' })
    expect(HttpErrorBody.create(400, 'X', 'y', { field: 'a' })).toEqual({ error: 'BAD_REQUEST', code: 'X', message: 'y', details: { field: 'a' } })
  })
})

describe('ResponseStream.toWeb abort reason', () => {
  async function* failing() {
    yield 'a'
    throw new Error('boom')
  }

  test('without silentAbort the consumer sees the original error', async () => {
    const reader = (ResponseStream.toWeb(failing()) as ReadableStream<Uint8Array>).getReader()
    await reader.read()
    const reason = await reader.read().then(() => 'resolved', (err: unknown) => err)
    expect((reason as Error).message).toBe('boom')
  })

  test('with silentAbort the stream errors with no reason, after onError', async () => {
    const seen: unknown[] = []
    const reader = (ResponseStream.toWeb(failing(), (err) => seen.push(err.cause), { silentAbort: true }) as ReadableStream<Uint8Array>).getReader()
    await reader.read()
    const reason = await reader.read().then(() => 'resolved', (err: unknown) => err)
    expect(reason).toBeUndefined()
    expect((seen[0] as Error).message).toBe('boom')
  })
})

describe('request adapters: rare failure paths', () => {
  test('bun getBody rejects when the body fails midway', async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('broken body'))
      }
    })
    const request = createBunRequest(new Request('http://x/', { method: 'POST', body }))
    await expect(request.getBody()).rejects.toMatchObject({ code: 'BODY_ABORTED' })
  })

  test('bun getTarget falls back to the raw url when it is not absolute', () => {
    const raw = { url: 'not a url', method: '', headers: new Headers() } as unknown as Request
    const request = createBunRequest(raw)
    expect(request.getTarget()).toBe('not a url')
    expect(request.getMethod()).toBe('GET')
  })

  test('node getBody rejects on a socket error and on the 30s timeout', async () => {
    const broken = fakeMessage()
    const pending = createNodeRequest(broken).getBody()
    broken.emit('error', new Error('reset'))
    await expect(pending).rejects.toMatchObject({ code: 'BODY_ABORTED', cause: { message: 'reset' } })

    jest.useFakeTimers()
    const slow = createNodeRequest(fakeMessage()).getBody()
    jest.advanceTimersByTime(30000)
    await expect(slow).rejects.toMatchObject({ code: 'BODY_TIMEOUT', status: 408, timeoutMs: 30000 })
  })
})
