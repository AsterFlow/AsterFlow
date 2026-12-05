import { describe, expect, test } from 'bun:test'
import { IncomingMessage } from 'node:http'
import { connect, Socket } from 'node:net'
import { z } from 'zod'
import { BodyAbortedError, BodyReadError, BodyTimeoutError, BodyTooLargeError, InvalidBodyError } from '../../../packages/request/src/controllers/BodyReadError'
import { DEFAULT_MAX_BODY_BYTES } from '../../../packages/request/src/index'
import { BodyParser } from '../../../packages/request/src/utils/BodyParser'
import { requestTarget } from '../../../packages/request/src/utils/requestTarget'
import { Method, extend } from '../../../packages/router/src/index'
import { ADAPTER_NAMES, serveApp } from '../../helpers/serve-app'
import { request as createBunRequest } from '../../../core/src/runtime/bun'
import { request as createNodeRequest } from '../../../core/src/runtime/node'

const bytes = (text: string) => new TextEncoder().encode(text)
const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(5)
}

/** Sends raw bytes and resolves with what came back when the connection ends or `stop` matches. */
function rawRequest(port: number, text: string, stop: RegExp): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => { socket.write(text) })
    let received = ''
    socket.on('data', (chunk) => {
      received += String(chunk)
      if (stop.test(received)) socket.destroy()
    })
    socket.on('close', () => resolve(received))
    socket.on('error', reject)
  })
}

describe('parsing by Content-Type', () => {
  test.each([
    ['application/json', '[1]', [1]],
    ['Application/JSON; charset=utf-8', 'null', null],
    ['application/vnd.api+json', '{"a":1}', { a: 1 }],
    ['application/x-www-form-urlencoded', 'a=1&a=2&b=%C3%A9', { a: ['1', '2'], b: 'é' }],
    ['text/plain', '123', '123'],
    ['text/plain', ' {"a":1}\n', ' {"a":1}\n'],
    [undefined, 'x', 'x'],
    ['application/json', '', {}],
    ['text/plain', '', {}]
  ])('%p %p', (type, text, expected) => {
    expect(BodyParser.parse(bytes(text), type)).toEqual(expected as never)
  })

  test('malformed JSON keeps the parser error as the cause and not in the message', () => {
    let error: unknown
    try { BodyParser.parse(bytes('{"secret'), 'application/json') } catch (err) { error = err }
    expect(error).toBeInstanceOf(InvalidBodyError)
    expect(error).toMatchObject({ code: 'INVALID_BODY', status: 400, message: 'Request body is not valid JSON' })
    expect((error as Error).cause).toBeInstanceOf(SyntaxError)
  })
})

describe('body read errors', () => {
  test('share a base class, a code and a status', () => {
    const errors = [new BodyTooLargeError(1), new InvalidBodyError('x'), new BodyTimeoutError(5), new BodyAbortedError()]
    expect(errors.map((error) => [error.code, error.status])).toEqual([['BODY_TOO_LARGE', 413], ['INVALID_BODY', 400], ['BODY_TIMEOUT', 408], ['BODY_ABORTED', 499]])
    for (const error of errors) expect(BodyReadError.is(error)).toBe(true)
    expect(BodyReadError.is(new Error('x'))).toBe(false)
    // Each class recognises only its own errors.
    const classes = [BodyTooLargeError, InvalidBodyError, BodyTimeoutError, BodyAbortedError]
    expect(classes.map((type) => errors.map((error) => type.is(error)))).toEqual(classes.map((_, row) => errors.map((_, column) => row === column)))
  })

  test('a body that stops arriving is a BodyTimeoutError, on Fetch and Node requests', async () => {
    const stalled = createBunRequest(new Request('http://x/', { method: 'POST', body: new ReadableStream({ pull: () => new Promise(() => undefined) }), duplex: 'half' } as RequestInit))
    stalled.limits = { bodyTimeoutMs: 10 }
    await expect(Promise.resolve(stalled.getBody())).rejects.toMatchObject({ code: 'BODY_TIMEOUT', timeoutMs: 10 })

    const message = new IncomingMessage(new Socket())
    Object.assign(message, { method: 'POST', url: '/', headers: { 'content-length': '5' } })
    const slow = createNodeRequest(message)
    slow.limits = { bodyTimeoutMs: 10 }
    await expect(Promise.resolve(slow.getBody())).rejects.toMatchObject({ code: 'BODY_TIMEOUT' })
  })
})

describe('request target', () => {
  test.each([
    [undefined, '/'],
    ['', '/'],
    ['/a?b=http://c', '/a?b=http://c'],
    ['*', '*'],
    ['http://host/p?q=1', '/p?q=1'],
    ['HTTPS://host:8443/p#frag', '/p'],
    ['http://host', '/'],
    ['http://host?q=/x', '/?q=/x'],
    ['http://host#/x', '/']
  ])('%p -> %p', (target, expected) => {
    expect(requestTarget(target)).toBe(expected)
  })
})

describe('limits on a served app', () => {
  for (const name of ADAPTER_NAMES) {
    const over = 'a'.repeat(DEFAULT_MAX_BODY_BYTES + 1)

    test(`${name}: maxBodyBytes Infinity opts out of the 1 MiB default`, async () => {
      const app = await serveApp(name, (app) => app.controller(new Method({ path: '/size', type: ['post'] })
        .handler(async ({ request, response }) => response.send({ size: (await request.getBody() as string).length }))), { maxBodyBytes: Infinity })
      try {
        const res = await fetch(`${app.url}/size`, { method: 'POST', body: over, headers: { 'content-type': 'text/plain' } })
        expect(await res.json()).toEqual({ size: over.length })
      } finally {
        await app.close()
      }
    })

    test(`${name}: getBodyStream({ maxBytes }) raises or lowers the limit of one route`, async () => {
      const read = (path: string, maxBytes: number) => extend(new Method({ path, type: ['post'] }), { rawBody: true }).handler(async ({ request, response }) => {
        try {
          return response.send({ size: (await new Response(request.getBodyStream({ maxBytes })).arrayBuffer()).byteLength })
        } catch (err) {
          return response.status(413).send({ limit: BodyTooLargeError.is(err) ? err.limit : 'other' })
        }
      })
      const app = await serveApp(name, (app) => {
        app.controller(read('/large', 4 * DEFAULT_MAX_BODY_BYTES) as never)
        app.controller(read('/small', 4) as never)
      })
      try {
        const large = await fetch(`${app.url}/large`, { method: 'POST', body: over, headers: { 'content-type': 'text/plain' } })
        expect(await large.json()).toEqual({ size: over.length })
        const small = await fetch(`${app.url}/small`, { method: 'POST', body: '12345', headers: { 'content-type': 'text/plain' } })
        expect([small.status, await small.json()]).toEqual([413, { limit: 4 }])
      } finally {
        await app.close()
      }
    })

    test(`${name}: an upload cut halfway never reaches the handler`, async () => {
      let runs = 0
      let aborted = 0
      const app = await serveApp(name, (app) => app
        .controller(new Method({ path: '/create', type: ['post'] }).handler(({ response }) => { runs++; return response.success('created') }))
        .controller(new Method({ path: '/create-typed', type: ['post'] }).schema(z.any()).handler(({ response }) => { runs++; return response.success('created') })))
      try {
        for (const path of ['/create', '/create-typed']) {
          await new Promise<void>((resolve) => {
            const socket = connect(app.port, '127.0.0.1', () => {
              socket.write(`POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"a":`, () => {
                setTimeout(() => { aborted++; socket.destroy(); resolve() }, 30)
              })
            })
            socket.on('error', () => undefined)
          })
        }
        // A whole request after the cut ones: the server had time to process them.
        const ok = await fetch(`${app.url}/create`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
        expect(await ok.text()).toBe('created')
        await Bun.sleep(30)
        expect([aborted, runs]).toEqual([2, 1])
      } finally {
        await app.close()
      }
    })

    test(`${name}: an absolute-form request target finds its route`, async () => {
      const app = await serveApp(name, (app) => app.controller(new Method({ path: '/p', type: ['get'] }).handler(({ response }) => response.success('found'))))
      try {
        const answer = await rawRequest(app.port, `GET http://127.0.0.1:${app.port}/p HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`, /found|Unable/)
        expect(answer).toStartWith('HTTP/1.1 200')
      } finally {
        await app.close()
      }
    })
  }
})

describe('a body read by someone else', () => {
  test('a destroyed, incomplete message rejects as aborted', async () => {
    const message = new IncomingMessage(new Socket())
    Object.assign(message, { method: 'POST', url: '/', headers: { 'content-length': '5' } })
    message.on('error', () => undefined)
    message.destroy()
    await until(() => message.destroyed)
    await expect(Promise.resolve(createNodeRequest(message).getBody())).rejects.toBeInstanceOf(BodyAbortedError)
  })

  test('getBody() after getBodyStream() rejects on a Fetch request too', async () => {
    const request = createBunRequest(new Request('http://x/', { method: 'POST', body: 'x' }))
    expect(request.getBodyStream()).not.toBeNull()
    expect(request.getBodyStream()).toBeNull()
    await expect(Promise.resolve(request.getBody())).rejects.toThrow('already taken by getBodyStream()')
  })
})
