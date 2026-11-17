import { afterEach, describe, expect, jest, test } from 'bun:test'
import type { IncomingMessage } from 'http'
import { PassThrough } from 'stream'
import { createBunRequest } from '../packages/request/src/adapters/bun'
import { createNodeRequest } from '../packages/request/src/adapters/node'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { ResponseStream } from '../packages/response/src/controllers/ResponseStream'
import { errorBody, HttpErrorBody } from '../packages/response/src/utils/errorBody'

// Funções que os testes de comportamento não chamam diretamente: helpers de
// status de uma linha e caminhos de falha raros dos adapters de request.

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
    const outgoing = response.getOutgoing()
    expect(outgoing.headers.get('x-tag')).toBe('a')
    expect(response.context.cookies).toEqual({ sid: '1' })
  })
})

describe('HttpErrorBody', () => {
  test('create() and the deprecated errorBody() build the same body', () => {
    expect(HttpErrorBody.create(401, 'INVALID_TOKEN', 'nope')).toEqual({ error: 'UNAUTHORIZED', code: 'INVALID_TOKEN', message: 'nope' })
    expect(errorBody(400, 'X', 'y', { field: 'a' })).toEqual(HttpErrorBody.create(400, 'X', 'y', { field: 'a' }))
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
  test('bun getBody resolves {} when reading the clone fails mid-body', async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('broken body'))
      }
    })
    const request = createBunRequest(new Request('http://x/', { method: 'POST', body }))
    expect(await request.getBody()).toEqual({})
  })

  test('bun getPathname falls back to the raw url when it is not absolute', () => {
    const raw = { url: 'not a url', method: '', headers: new Headers() } as unknown as Request
    const request = createBunRequest(raw)
    expect(request.getPathname()).toBe('not a url')
    expect(request.getMethod()).toBe('GET')
  })

  test('node getBody rejects on a socket error and on the 30s timeout', async () => {
    const broken = fakeMessage()
    const pending = createNodeRequest(broken).getBody()
    broken.emit('error', new Error('reset'))
    await expect(pending).rejects.toThrow('[NodeAdapter] Error reading request body: reset')

    jest.useFakeTimers()
    const slow = createNodeRequest(fakeMessage()).getBody()
    jest.advanceTimersByTime(30000)
    await expect(slow).rejects.toThrow('[NodeAdapter] Request body read timeout (30s)')
  })
})
