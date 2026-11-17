import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import { request, type Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { BodyConsumedError, BodyTooLargeError } from '../packages/request/src/index'
import { Method } from '../packages/router/src/index'

class QuietLogger extends Logger {
  override info() {}
  override warn() {}
  override error() {}
}

type App = { listen: (...args: never[]) => Promise<void>, close(options?: { force?: boolean }): Promise<void>, driver: AnyAdapter }
const RUNTIMES = ['node', 'bun', 'express', 'fastify'] as const
const apps: App[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close({ force: true })
})

async function serve(runtime: typeof RUNTIMES[number], route: Parameters<AsterFlow['controller']>[0], body?: { maxBufferBytes?: number }): Promise<string> {
  const app = new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger: new QuietLogger(), body }).controller(route) as unknown as App
  apps.push(app)
  if (runtime === 'node') await Reflect.apply(app.listen, app, [{ port: 0, host: '127.0.0.1' }])
  if (runtime === 'express') await Reflect.apply(app.listen, app, [express(), 0, '127.0.0.1'])
  if (runtime === 'fastify') await Reflect.apply(app.listen, app, [fastify(), { port: 0, host: '127.0.0.1' }, () => {}])
  if (runtime === 'bun') {
    await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
    return (app.driver.server as unknown as Bun.Server<unknown>).url.origin
  }
  return `http://127.0.0.1:${((app.driver.server as HttpServer).address() as AddressInfo).port}`
}

// Corpo realmente chunked (sem Content-Length), via node:http.
function postChunked(url: string, text: string): Promise<{ status: number, json: unknown }> {
  return new Promise((resolve, reject) => {
    const req = request(`${url}/b`, { method: 'POST', headers: { 'content-type': 'text/plain', 'transfer-encoding': 'chunked' } }, (res) => {
      let data = ''
      res.on('data', (c: Buffer) => { data += c.toString() })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(data) }))
    })
    req.on('error', reject)
    req.write(text.slice(0, 4))
    req.end(text.slice(4))
  })
}

const classify = (err: unknown) => err instanceof BodyConsumedError ? 'consumed' : BodyTooLargeError.is(err) ? (err.perCall ? 'perCall' : 'global') : 'other'
const text = 'hello world, more than five bytes'

async function run(runtime: typeof RUNTIMES[number], body?: { maxBufferBytes?: number }) {
  const route = new Method({ path: '/b', methods: ['post'] }).extend({ rawBody: true }).handler(async ({ request, response }) => {
    const limited = await Promise.resolve(request.getBody({ maxBytes: 5 })).then(() => 'ok', classify)
    const plain = await Promise.resolve(request.getBody()).then((v) => v, classify)
    return response.success({ limited, plain })
  })
  const url = await serve(runtime, route, body)
  const res = await postChunked(url, text)
  expect(res.status).toBe(200)
  return res.json
}

describe('round 5 fix 3: per-call rejection without maxBodyBytes (chunked)', () => {
  for (const runtime of RUNTIMES) {
    test(`${runtime}: body.maxBufferBytes makes maxBytes a post-check; later plain getBody() resolves`, async () => {
      expect(await run(runtime, { maxBufferBytes: 1000 })).toEqual({ limited: 'perCall', plain: text })
    })
    test(`${runtime}: body.maxBufferBytes exceeded is a global (non per-call) 413`, async () => {
      expect(await run(runtime, { maxBufferBytes: 8 })).toEqual({ limited: 'global', plain: 'global' })
    })
  }
  for (const runtime of RUNTIMES) {
    test(`${runtime}: without any ceiling, later plain getBody() raises BodyConsumedError`, async () => {
      expect(await run(runtime)).toEqual({ limited: 'perCall', plain: 'consumed' })
    })
  }
  test('BodyConsumedError shape', () => {
    const err = new BodyConsumedError(5)
    expect([err.code, err.status, err.limit, err.name, err.perCall, err.consumed, BodyTooLargeError.is(err)]).toEqual(['BODY_TOO_LARGE', 413, 5, 'BodyConsumedError', true, true, true])
    expect(err.message).toContain('per-call')
  })
})
