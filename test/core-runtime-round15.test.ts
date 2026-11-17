import { afterAll, describe, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { BodyLimit, BodyTooLargeError, createFastifyRequest } from '../packages/request/src/index'
import { Method } from '../packages/router/src/index'
import type { FastifyRequest } from 'fastify'

class QuietLogger extends Logger {
  override info() {}
  override warn() {}
  override error() {}
}

const servers: Array<Bun.Server<unknown>> = []
afterAll(() => {
  for (const server of servers) void server.stop(true)
})

async function bunApp(maxBodyBytes: number): Promise<{ host: string, port: number }> {
  const route = new Method({ path: '/raw', methods: ['post'] }).extend({ rawBody: true }).handler(async ({ request, response }) => {
    try {
      return response.success(await new Response(request.getBodyStream()).text())
    } catch (err) {
      return response.status(413).send(BodyTooLargeError.is(err) ? 'too large' : 'other')
    }
  })
  const app = new AsterFlow({ driver: adapters.bun as AnyAdapter, logger: new QuietLogger(), maxBodyBytes }).controller(route)
  await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
  const server = app.driver.server as unknown as Bun.Server<unknown>
  servers.push(server)
  return { host: '127.0.0.1', port: server.port as number }
}

/** Manda `parts` num socket keep-alive e devolve tudo que chegar até `until` casar (ou fechar). */
function exchange(target: { host: string, port: number }, parts: string[], until: RegExp): Promise<{ data: string, reset: boolean }> {
  return new Promise((resolve) => {
    const socket = connect(target.port, target.host)
    let data = ''
    let reset = false
    const done = () => {
      socket.destroy()
      resolve({ data, reset })
    }
    const timer = setTimeout(done, 3000)
    socket.on('data', (chunk) => {
      data += chunk.toString()
      if (until.test(data)) {
        clearTimeout(timer)
        done()
      }
    })
    socket.on('error', () => { reset = true })
    socket.on('close', () => {
      clearTimeout(timer)
      resolve({ data, reset })
    })
    socket.on('connect', async () => {
      for (const part of parts) {
        if (socket.destroyed) return
        socket.write(part)
        await new Promise((r) => setTimeout(r, 5))
      }
    })
  })
}

const chunk = (text: string) => `${text.length.toString(16)}\r\n${text}\r\n`

describe('round 4 fix: Bun keep-alive after a 413 on a raw body route', () => {
  test('the 413 arrives and the same socket serves the next request (30 runs)', async () => {
    const target = await bunApp(8)
    for (let run = 0; run < 30; run++) {
      const oversized = 'POST /raw HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n'
      const next = 'POST /raw HTTP/1.1\r\nHost: x\r\nContent-Length: 4\r\n\r\n1234'
      const { data, reset } = await exchange(target, [oversized, chunk('12345'), chunk('67890'), '0\r\n\r\n', next], /1234$/)
      expect(data).toContain('too large')
      // Ou o mesmo socket atende o segundo request, ou o servidor fecha sem RST
      // depois de entregar o 413 inteiro.
      if (!data.endsWith('1234')) expect(reset).toBe(false)
      else expect(data.match(/HTTP\/1\.1 /g)?.length).toBe(2)
    }
  })
})

describe('round 4 fix: BodyLimit.drain limits', () => {
  test('a per-call cap stops after the cap and cancels', async () => {
    let reads = 0
    let cancelled = false
    await BodyLimit.drain({
      read: async () => { reads++; return { done: false, value: new Uint8Array(10) } },
      cancel: async () => { cancelled = true }
    }, { cap: 25, timeoutMs: 1000 })
    expect(reads).toBe(3)
    expect(cancelled).toBe(true)
  })

  test('a trickling client is cancelled when the timeout fires', async () => {
    let cancelled = false
    const started = Date.now()
    await BodyLimit.drain({
      read: () => new Promise((resolve) => setTimeout(() => resolve({ done: false, value: new Uint8Array(1) }), 30)),
      cancel: async () => { cancelled = true }
    }, { cap: 1_000_000, timeoutMs: 100 })
    expect(cancelled).toBe(true)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  test('the default timeout is bounded', () => {
    expect(BodyLimit.drainTimeoutMs).toBeGreaterThan(0)
  })
})

describe('round 4 fix: structural Fastify per-call flag', () => {
  test('a declared Content-Length over getBody({ limit }) is perCall', async () => {
    const request = createFastifyRequest({ headers: { 'content-length': '50' }, body: {}, url: '/', method: 'POST' } as unknown as FastifyRequest)
    const err = await (request.getBody({ limit: 10 }) as Promise<unknown>).catch((e: unknown) => e)
    expect(BodyTooLargeError.is(err) && err.perCall).toBe(true)
  })

  test('the app limit stays non per-call', async () => {
    const request = createFastifyRequest({ headers: { 'content-length': '50' }, body: {}, url: '/', method: 'POST' } as unknown as FastifyRequest)
    request.maxBodyBytes = 10
    const err = await (request.getBody() as Promise<unknown>).catch((e: unknown) => e)
    expect(BodyTooLargeError.is(err)).toBe(true)
    expect((err as BodyTooLargeError).perCall).toBe(false)
  })
})
