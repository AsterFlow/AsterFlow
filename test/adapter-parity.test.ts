import { beforeAll, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { Plugin } from '../packages/plugin/src/index'
import { Method } from '../packages/router/src/index'
import { AdapterMatrix, type MatrixAdapter, type MatrixRow } from './fixtures/node-probes/adapter-matrix'
import type { LifecycleResult } from './fixtures/node-probes/adapter-lifecycle'
import { NodeProbe } from './helpers/node-probe'

class QuietLogger extends Logger {
  protected override write(): void {}
}

const JSON_TYPE = 'application/json'

/** The contract: the same request gets the same answer on every adapter. */
const EXPECTED: Record<string, Partial<MatrixRow>> = {
  json: { status: 200, body: { type: 'object', value: { a: 1 } } },
  jsonSuffix: { status: 200, body: { type: 'object', value: { a: 1 } } },
  form: { status: 200, body: { type: 'object', value: { a: '1', b: '2' } } },
  text: { status: 200, body: { type: 'string', value: 'hello' } },
  untyped: { status: 200, body: { type: 'string', value: 'raw' } },
  malformed: { status: 400, type: JSON_TYPE, body: expect.objectContaining({ error: 'BAD_REQUEST', code: 'INVALID_BODY' }) },
  tooLarge: { status: 413, type: JSON_TYPE, body: expect.objectContaining({ code: 'PAYLOAD_TOO_LARGE', details: { limit: 1024 * 1024 } }) },
  atLimit: { status: 200 },
  signup: { status: 201, body: '' },
  invalid: { status: 422, body: expect.objectContaining({ code: 'VALIDATION_FAILED', details: { issues: [expect.objectContaining({ path: ['password'], code: 'invalid_type' })] } }) },
  silent: { status: 200, body: '' },
  nothing: { status: 200, body: '' },
  guarded: { status: 401, body: { by: 'middleware' } },
  own: { status: 202, body: { own: true } },
  thrown: { status: 403, body: { thrown: true } },
  missing: { status: 404, body: expect.objectContaining({ code: 'ROUTE_NOT_FOUND' }) }
}

describe('the same request gets the same answer', () => {
  for (const name of ['bun', 'node', 'express', 'fastify'] as const satisfies readonly MatrixAdapter[]) {
    test(`${name} adapter, under Bun`, async () => {
      expect(await AdapterMatrix.run(name)).toMatchObject(EXPECTED)
    })
  }

  for (const name of ['bun', 'node', 'express'] as const) {
    test(`an undecodable path reaches the app on ${name}`, async () => {
      const { port, close } = await AdapterMatrix.listen(name)
      const raw = await AdapterMatrix.raw(port, '/%').finally(close)
      expect(raw).toStartWith('HTTP/1.1 404')
      expect(raw).toContain('ROUTE_NOT_FOUND')
    })
  }
})

describe.skipIf(NodeProbe.skip)('on real Node', () => {
  let results: Record<string, LifecycleResult>
  beforeAll(async () => {
    results = await NodeProbe.run(NodeProbe.node!, NodeProbe.bundle('test/fixtures/node-probes/adapter-lifecycle.ts'))
  }, 60_000)

  for (const name of ['node', 'express', 'fastify']) {
    test(`${name}: the same request gets the same answer`, () => {
      expect(results[name]!.matrix).toMatchObject(EXPECTED)
    })

    test(`${name}: a client reset during a pending upgrade does not stop the process`, () => {
      expect(results[name]).toMatchObject({ upgraded: true, afterReset: 200 })
    })

    test(`${name}: close() waits for the request in flight, not for its keep-alive connection`, () => {
      const { closeMs, connection, busyCloseMs } = results[name]!
      expect(connection).toBe('close')
      expect(closeMs).toBeLessThan(1500)
      expect(busyCloseMs).toBeLessThan(1500)
    })
  }
})

describe('errors raised by the host framework', () => {
  const seen: number[] = []
  const tracker = Plugin.create({ name: 'tracker' })
    .on('onSend', ({ response }) => { response.setHeader('x-hook', 'ran') })
    .on('onFinal', ({ response }) => { seen.push(response.getStatus()) })
  const route = () => new Method({ path: '/echo', methods: ['post'] }).handler(({ schema, response }) => response.send({ got: schema }))

  async function expressApp(setup: (instance: ReturnType<typeof express>) => void) {
    const instance = express()
    setup(instance)
    const app = new AsterFlow({ driver: adapters.express, logger: new QuietLogger() }).use(tracker).controller(route())
    await app.listen(instance, 0)
    const address = app.driver.server!.address() as { port: number }
    const send = (body: string, type = JSON_TYPE) => fetch(`http://localhost:${address.port}/echo`, { method: 'POST', body, headers: { 'content-type': type } })
    return { app, send }
  }

  test('express: body parser failures use the AsterFlow format and run the hooks', async () => {
    const { app, send } = await expressApp((instance) => { instance.use(express.json({ limit: 20 })) })
    try {
      seen.length = 0
      const malformed = await send('{bad')
      expect(malformed.status).toBe(400)
      expect(malformed.headers.get('x-hook')).toBe('ran')
      const text = await malformed.text()
      expect(JSON.parse(text)).toMatchObject({ code: 'INVALID_BODY' })
      expect(text).not.toContain('bad')
      const large = await send(JSON.stringify({ a: 'x'.repeat(50) }))
      expect(large.status).toBe(413)
      expect(await large.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE', details: { limit: 20 } })
      const charset = await send('{}', 'application/json; charset=nope')
      expect(charset.status).toBe(415)
      expect(await charset.json()).toMatchObject({ error: 'UNSUPPORTED_MEDIA_TYPE', code: 'UNSUPPORTED_MEDIA_TYPE' })
      expect(seen).toEqual([400, 413, 415])
      expect(await (await send('{"a":1}')).json()).toEqual({ got: { a: 1 } })
    } finally {
      await app.close({ force: true })
    }
  })

  test('express: an error of another middleware becomes the standard 500, unless the response already started', async () => {
    const { app, send } = await expressApp((instance) => {
      instance.use((req, res, next) => {
        if (req.headers['content-type'] === 'text/started') {
          res.writeHead(200)
          res.write('partial')
        }
        next(new Error('boom'))
      })
    })
    try {
      const failed = await send('{}')
      expect(failed.status).toBe(500)
      expect(await failed.json()).toMatchObject({ code: 'INTERNAL_ERROR' })
      const started = await send('{}', 'text/started').then((res) => res.text()).catch(() => 'aborted')
      expect(started).not.toContain('INTERNAL_ERROR')
    } finally {
      await app.close({ force: true })
    }
  })

  test('fastify: a malformed Content-Type reaches the route as text, as on the other adapters; the user routes keep their parsers and errors', async () => {
    const instance = fastify()
    instance.post('/native', async (request) => ({ native: request.body }))
    instance.addHook('preHandler', async (request) => {
      if (request.headers['x-fail']) throw new Error('hook failed')
    })
    const app = new AsterFlow({ driver: adapters.fastify, logger: new QuietLogger() }).use(tracker).controller(route())
    await app.listen(instance, { port: 0 })
    const { port } = app.driver.server!.address() as { port: number }
    const send = (path: string, body: string, headers: Record<string, string>) => fetch(`http://localhost:${port}${path}`, { method: 'POST', body, headers })
    try {
      const untyped = await send('/echo', 'x', { 'content-type': ';;;' })
      expect(untyped.headers.get('x-hook')).toBe('ran')
      expect([untyped.status, await untyped.json()]).toEqual([200, { got: 'x' }])
      expect(await (await send('/native', '{"a":1}', { 'content-type': JSON_TYPE })).json()).toEqual({ native: { a: 1 } })
      const hook = await send('/echo', '{}', { 'content-type': JSON_TYPE, 'x-fail': '1' })
      expect(hook.status).toBe(500)
      expect(await hook.json()).toMatchObject({ message: 'hook failed' })
    } finally {
      await app.close({ force: true })
    }
  })
})
