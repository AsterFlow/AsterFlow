import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import type { Server as HttpServer, IncomingMessage } from 'http'
import { createServer as createHttpsServer } from 'https'
import type { AddressInfo } from 'net'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { AsterRequest, createBunRequest, createExpressRequest, createFastifyRequest, createNodeRequest } from '../packages/request/src/index'
import { BodyLimit } from '../packages/request/src/utils/BodyLimit'
import { IncomingBody } from '../packages/request/src/utils/IncomingBody'
import { ForwardedHeader } from '../packages/request/src/utils/Forwarded'
import { Method } from '../packages/router/src/index'

// Self-signed certificate (CN=localhost, valid for 100 years), only for the TLS tests.
const TLS = {
  key: `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQglW8qIcUwkbOASleY
eUwaoXkGJmHECy0ICtJKBT86bXChRANCAATZG7reYbiFnSBRRaRcqx13njVlVCMq
eK2J2C8T+aVYu02mP/pj7Q//St6Wd8lxYHCOlHM7hyi3exFEDqe5f9Go
-----END PRIVATE KEY-----`,
  cert: `-----BEGIN CERTIFICATE-----
MIIBfzCCASWgAwIBAgIUe6r2WmBFaXjwmesO9v0oWuTop7cwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTExNzAzNTUxN1oYDzIxMjYxMDI0
MDM1NTE3WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAATZG7reYbiFnSBRRaRcqx13njVlVCMqeK2J2C8T+aVYu02mP/pj7Q//
St6Wd8lxYHCOlHM7hyi3exFEDqe5f9Goo1MwUTAdBgNVHQ4EFgQU14jL5Gtd9zLu
SGUfLvyWFVn/BNIwHwYDVR0jBBgwFoAU14jL5Gtd9zLuSGUfLvyWFVn/BNIwDwYD
VR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNIADBFAiB6kpOvkzRrfzhDUP0TWX13
DlYXgZixYdjptDUILHhWLQIhAPUO01H/Zrbqk+PdkrCsZ+ZycxiSpu37Dd8mVJ+p
rMDY
-----END CERTIFICATE-----`
}
const insecure = { tls: { rejectUnauthorized: false } } as RequestInit

class QuietLogger extends Logger {
  override info() {}
  override warn() {}
  override error() {}
}

type App = { listen: (...args: never[]) => Promise<void>, close(options?: { force?: boolean }): Promise<void>, driver: AnyAdapter }
const apps: App[] = []
const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close({ force: true })
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

type Runtime = 'node' | 'bun' | 'express' | 'fastify'
type Options = ConstructorParameters<typeof AsterFlow>[0]

function rawFastify() {
  const instance = fastify()
  instance.removeAllContentTypeParsers()
  instance.addContentTypeParser('*', (_request, _payload, done) => done(null))
  return instance
}

async function serve(runtime: Runtime, build: (app: AsterFlow) => unknown, options: Options = {}): Promise<string> {
  const base = new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger: new QuietLogger(), ...options })
  const app = (build(base) ?? base) as unknown as App
  apps.push(app)
  if (runtime === 'bun') {
    await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
    return (app.driver.server as unknown as Bun.Server<unknown>).url.origin
  }
  if (runtime === 'node') await Reflect.apply(app.listen, app, [{ port: 0, host: '127.0.0.1' }])
  if (runtime === 'express') await Reflect.apply(app.listen, app, [express(), 0, '127.0.0.1'])
  if (runtime === 'fastify') await Reflect.apply(app.listen, app, [rawFastify(), { port: 0, host: '127.0.0.1' }, () => {}])
  return `http://127.0.0.1:${((app.driver.server as HttpServer).address() as AddressInfo).port}`
}

// Chunked body (no Content-Length): the limit is hit while reading, not in `checkDeclared`.
const chunked = (size: number) => new ReadableStream<Uint8Array>({
  start(controller) {
    controller.enqueue(new Uint8Array(size).fill(97))
    controller.close()
  }
})

describe('getBody() 413 uses the app drain settings on every adapter', () => {
  for (const runtime of ['node', 'express', 'fastify'] as const) {
    test(`${runtime}: IncomingBody.drain receives the app cap and timeout`, async () => {
      const spy = spyOn(IncomingBody, 'drain')
      try {
        const route = new Method({ path: '/up', methods: ['post'] }).handler(async ({ request, response }) => response.success(await request.getBody()))
        const a = await serve(runtime, (app) => app.controller(route), { maxBodyBytes: 10, body: { drainCap: 4096, drainTimeoutMs: 40 } })
        const b = await serve(runtime, (app) => app.controller(route), { maxBodyBytes: 10, body: { drainCap: 2048, drainTimeoutMs: 30 } })
        for (const url of [a, b]) {
          const res = await fetch(`${url}/up`, { method: 'POST', body: chunked(200_000), duplex: 'half' } as RequestInit)
          expect(res.status).toBe(413)
          await res.arrayBuffer().catch(() => undefined)
        }
        // Express/Fastify drenam pelo cancelamento do stream, depois do 413 sair.
        for (let i = 0; i < 50 && spy.mock.calls.length < 2; i++) await Bun.sleep(10)
        const args = spy.mock.calls.map((call) => call[1])
        expect(args).toContainEqual(expect.objectContaining({ cap: 4096, timeoutMs: 40 }))
        expect(args).toContainEqual(expect.objectContaining({ cap: 2048, timeoutMs: 30 }))
      } finally {
        spy.mockRestore()
      }
    })
  }

  test('bun: BodyLimit.drain receives the app cap after a getBody() 413', async () => {
    const spy = spyOn(BodyLimit, 'drain')
    try {
      const route = new Method({ path: '/up', methods: ['post'] }).handler(async ({ request, response }) => response.success(await request.getBody()))
      const url = await serve('bun', (app) => app.controller(route), { maxBodyBytes: 10, body: { drainCap: 4096, drainTimeoutMs: 40 } })
      const res = await fetch(`${url}/up`, { method: 'POST', body: chunked(200_000), duplex: 'half' } as RequestInit)
      expect(res.status).toBe(413)
      expect(spy.mock.calls.map((call) => call[1])).toContainEqual({ cap: 4096, timeoutMs: 40 })
    } finally {
      spy.mockRestore()
    }
  })

  test('BodyLimit.bytes forwards its drain options to stream()', async () => {
    const spy = spyOn(BodyLimit, 'stream')
    try {
      await expect(BodyLimit.bytes(chunked(20), 5, { cap: 3, timeoutMs: 7 })).rejects.toThrow('limit of 5')
      expect(spy.mock.calls[0]?.[3]).toEqual({ cap: 3, timeoutMs: 7 })
      expect(await BodyLimit.bytes(chunked(2), 5)).toHaveLength(2)
    } finally {
      spy.mockRestore()
    }
  })

  test('IncomingBody.drain destroys the message after timeoutMs when there is no response', async () => {
    const { PassThrough } = await import('stream')
    const message = new PassThrough() as unknown as IncomingMessage
    let destroyed = false
    message.destroy = (() => { destroyed = true; return message }) as never
    IncomingBody.drain(message, { cap: 1, timeoutMs: 5 })
    message.emit('data', Buffer.from('abc'))
    await Bun.sleep(30)
    expect(destroyed).toBe(true)
  })
})

describe('getOrigin() uses the socket protocol on a direct TLS server', () => {
  test('node https.createServer: https:// without trustProxy', async () => {
    const server = createHttpsServer(TLS, (req, res) => {
      res.end(String(createNodeRequest(req, AsterRequest, res).getOrigin()))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise((resolve) => server.close(resolve)))
    const { port } = server.address() as AddressInfo
    expect(await (await fetch(`https://127.0.0.1:${port}/`, insecure)).text()).toBe(`https://127.0.0.1:${port}`)
  })

  test('Bun.serve with tls: https:// without trustProxy', async () => {
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', tls: TLS, fetch: (req) => new Response(String(createBunRequest(req).getOrigin())) })
    cleanups.push(() => server.stop(true))
    expect(await (await fetch(`https://127.0.0.1:${server.port}/`, insecure)).text()).toBe(`https://127.0.0.1:${server.port}`)
  })

  test('express on https.createServer: https:// without trustProxy', async () => {
    const app = express()
    app.get('/', (req, res) => { res.send(String(createExpressRequest(req).getOrigin())) })
    const server = createHttpsServer(TLS, app)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise((resolve) => server.close(resolve)))
    const { port } = server.address() as AddressInfo
    expect(await (await fetch(`https://127.0.0.1:${port}/`, insecure)).text()).toBe(`https://127.0.0.1:${port}`)
  })

  test('fastify({ https }): https:// without trustProxy', async () => {
    const app = fastify({ https: TLS })
    app.get('/', (req, reply) => reply.send(String(createFastifyRequest(req).getOrigin())))
    await app.listen({ port: 0, host: '127.0.0.1' })
    cleanups.push(() => app.close())
    const { port } = app.server.address() as AddressInfo
    expect(await (await fetch(`https://127.0.0.1:${port}/`, insecure)).text()).toBe(`https://127.0.0.1:${port}`)
  })

  test('plain http servers stay http; an explicit protocol option wins', async () => {
    const route = new Method({ path: '/o', methods: ['get'] }).handler(({ request, response }) => response.success(`${request.getOrigin()} ${request.getOrigin({ protocol: 'https' })}`))
    for (const runtime of ['node', 'bun', 'express', 'fastify'] as const) {
      const url = await serve(runtime, (app) => app.controller(route))
      const host = url.slice('http://'.length)
      expect(await (await fetch(`${url}/o`)).text()).toBe(`http://${host} https://${host}`)
    }
  })

  test('express and fastify read socket.encrypted', () => {
    const headers = { host: 'a.test' }
    const tlsReq = { headers, method: 'GET', url: '/', socket: { encrypted: true } }
    expect(createExpressRequest(tlsReq as never).getOrigin()).toBe('https://a.test')
    expect(createExpressRequest({ ...tlsReq, socket: {} } as never).getOrigin()).toBe('http://a.test')
    expect(createExpressRequest({ headers, method: 'GET', url: '/' } as never).getOrigin()).toBe('http://a.test')
    expect(createFastifyRequest({ headers, method: 'GET', url: '/', raw: tlsReq } as never).getOrigin()).toBe('https://a.test')
    expect(createFastifyRequest({ headers, method: 'GET', url: '/' } as never).getOrigin()).toBe('http://a.test')
    expect(createNodeRequest({ headers, method: 'GET', url: '/' } as never).getOrigin()).toBe('http://a.test')
  })
})

describe('Forwarded parsing (RFC 7239) and host allowlist', () => {
  const origin = (headers: Record<string, string>) => new AsterRequest({} as never, {
    getHeaders: () => ({ host: 'direct.test', ...headers }),
    getMethod: () => 'GET',
    getPathname: () => '/',
    getBody: () => ({})
  }).getOrigin({ trustProxy: true })

  test('quoted values keep , and ; and escaped quotes are unescaped', () => {
    expect(ForwardedHeader.first('for="a,b";Host="x.test:8080";PROTO=https, host=second.test')).toEqual(new Map([['for', 'a,b'], ['host', 'x.test:8080'], ['proto', 'https']]))
    expect(ForwardedHeader.first('for="a\\"b";flag;host=h.test').get('for')).toBe('a"b')
    expect(ForwardedHeader.first('flag;host=h.test').get('host')).toBe('h.test')
    expect(ForwardedHeader.first(' ; host=a.test;host=b.test').get('host')).toBe('a.test')
    expect(ForwardedHeader.first('').size).toBe(0)
    expect(ForwardedHeader.first('host="unterminated').get('host')).toBe('unterminated')
    expect(ForwardedHeader.first('=x;host=a').get('host')).toBe('a')
  })

  test('quoted IPv6 host with port; mixed-case keys', () => {
    expect(origin({ forwarded: 'For="[2001:db8::1]";Host="[::1]:8080";Proto=HTTPS' })).toBe('https://[::1]:8080')
  })

  test('Forwarded and X-Forwarded-* are never mixed', () => {
    // Forwarded has proto and no host: the host is the one of the request, not X-Forwarded-Host.
    expect(origin({ forwarded: 'proto=https', 'x-forwarded-host': 'other.test' })).toBe('https://direct.test')
    // Forwarded without proto/host (only for=): the X-Forwarded-* pair is used.
    expect(origin({ forwarded: 'for=1.2.3.4', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'x.test' })).toBe('https://x.test')
  })

  test('hosts outside the allowlist are refused', () => {
    for (const host of ['"evil"', 'a<b', 'a\u0001b', 'a b', 'user@h', 'h/p', 'h:port', 'h:123456', '[zz::1]']) {
      expect(ForwardedHeader.isHost(host)).toBe(false)
    }
    for (const host of ['a.test', 'A-b.test:443', '127.0.0.1:8080', '[::1]', '[2001:db8::1]:80', 'under_score']) {
      expect(ForwardedHeader.isHost(host)).toBe(true)
    }
    expect(origin({ forwarded: 'host="a<b"' })).toBeUndefined()
  })
})
