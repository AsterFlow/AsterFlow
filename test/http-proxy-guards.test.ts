import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { createServer, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import express from 'express'
import fastify from 'fastify'
import { z } from 'zod'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters, type AnyAdapter } from '../packages/adapter/src/index'
import type { AsterRequest } from '../packages/request/src/index'
import { Match, Method, Middleware } from '../packages/router/src/index'
import { authPlugin, AuthResult, AuthStrategy } from '../plugins/auth/src/index'
import { httpProxyPlugin } from '../plugins/http-proxy/src/index'
import { multipartPlugin } from '../plugins/multipart/src/index'
import { rateLimitPlugin } from '../plugins/rate-limit/src/index'

class QuietLogger extends Logger {
  protected override write(): void {}
}

/** What these tests use of an app, whatever its adapter. */
interface TestApp {
  use(plugin: unknown, config?: unknown): TestApp
  controller(route: unknown): TestApp
  listen(...args: unknown[]): Promise<void>
  close(options?: { force?: boolean }): Promise<void>
  driver: { server?: unknown }
}

let reached: string[] = []
let upstream: Server
let target = ''
beforeAll(async () => {
  upstream = createServer((request, response) => {
    reached.push(`${request.method} ${request.url}`)
    request.resume()
    response.end('internal')
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  target = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
})
afterAll(() => { upstream.closeAllConnections(); upstream.close() })
beforeEach(() => { reached = [] })

const apps: TestApp[] = []
afterEach(async () => { for (const app of apps.splice(0)) await app.close({ force: true }) })

function create(driver: AnyAdapter = adapters.node): TestApp {
  const app = new AsterFlow({ driver: driver as typeof adapters.node, logger: new QuietLogger() }) as unknown as TestApp
  apps.push(app)
  return app
}

const portOf = (app: TestApp): number => {
  const server = app.driver.server as Server & { port?: number }
  return server.port ?? (server.address() as AddressInfo).port
}

async function listen(app: TestApp): Promise<string> {
  await app.listen({ port: 0, host: '127.0.0.1' })
  return `http://127.0.0.1:${portOf(app)}`
}

const deny = new Middleware({ name: 'deny', onRun: ({ response }) => response.unauthorized({ code: 'DENIED' }) })
/** Lets `x-key: ok` through and refuses the rest. */
const key = new Middleware({ name: 'key', onRun: ({ request, response, next }) => request.getHeaders()['x-key'] === 'ok' ? next({}) : response.forbidden({ code: 'NO_KEY' }) })
/** Identifies the user by the `x-user` header. */
class HeaderStrategy extends AuthStrategy<{ id: string }> {
  readonly name = 'header'
  readonly scheme = 'Header'
  authenticate(request: AsterRequest) {
    const id = request.getHeaders()['x-user']
    return id ? AuthResult.success({ id }) : AuthResult.skip()
  }
}
const route = (path: string) => new Method({ path, methods: ['get', 'post', 'delete'] })

const targets: Array<{ name: string, driver: AnyAdapter, args: () => unknown[] }> = [
  { name: 'node', driver: adapters.node, args: () => [{ port: 0, host: '127.0.0.1' }] },
  { name: 'express', driver: adapters.express, args: () => [express(), 0, '127.0.0.1'] },
  { name: 'fastify', driver: adapters.fastify, args: () => [fastify(), { port: 0, host: '127.0.0.1' }, () => {}] },
  { name: 'bun', driver: adapters.bun, args: () => [{ port: 0, hostname: '127.0.0.1' }] }
]

describe.each(targets)('middlewares of a .proxy() route on $name', ({ driver, args }) => {
  test('a refusal is answered without reaching the upstream', async () => {
    const app = create(driver).use(httpProxyPlugin).controller(route('/secure').use([key]).proxy(target).handler(({ response }) => response.success({})))
    await app.listen(...args())
    const url = `http://127.0.0.1:${portOf(app)}/secure`
    const refused = await fetch(url)
    expect([refused.status, await refused.json()]).toEqual([403, { code: 'NO_KEY' }])
    expect(reached).toEqual([])
    expect(await (await fetch(url, { headers: { 'x-key': 'ok' } })).text()).toBe('internal')
    expect(reached).toEqual(['GET /secure'])
  })
})

describe('guards of proxied requests', () => {
  test('a middleware sees the path params; invalid ones answer 400', async () => {
    const seen: unknown[] = []
    const params = new Middleware({ name: 'params', onRun: ({ request, next }) => { seen.push(request.url.getParams()); return next({}) } })
    const url = await listen(create().use(httpProxyPlugin).controller(route('/users/:id.number').use([params]).proxy(target).handler(({ response }) => response.success({}))))
    expect((await fetch(`${url}/users/7`)).status).toBe(200)
    expect(seen).toEqual([{ id: 7 }])
    const invalid = await fetch(`${url}/users/x`)
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ code: 'AST_ERROR' })
    expect(reached).toEqual(['GET /users/7'])
  })

  test('any other failure while reading the params also answers 400', async () => {
    const url = await listen(create().use(httpProxyPlugin).controller(route('/users/:id').use([key]).proxy(target).handler(({ response }) => response.success({}))))
    const descriptor = Object.getOwnPropertyDescriptor(Match.prototype, 'params')!
    try {
      for (const thrown of [new Error('boom'), 'boom']) {
        Object.defineProperty(Match.prototype, 'params', { configurable: true, get() { throw thrown } })
        const invalid = await fetch(`${url}/users/7`)
        expect([invalid.status, await invalid.json()]).toMatchObject([400, { code: 'AST_ERROR', message: 'boom', details: { code: 'E_PARAMS', start: 0, end: 0 } }])
      }
    } finally {
      Object.defineProperty(Match.prototype, 'params', descriptor)
    }
    expect(reached).toEqual([])
  })

  test('the middlewares of a route that a prefix covers run too', async () => {
    const url = await listen(create().use(httpProxyPlugin, { routes: { '/api': target } }).controller(route('/api/admin').use([deny]).handler(({ response }) => response.success({}))))
    expect((await fetch(`${url}/api/admin`)).status).toBe(401)
    expect((await fetch(`${url}/api/open`)).status).toBe(200)
    expect(reached).toEqual(['GET /open'])
  })

  test('dot segments do not lead from an open route to a guarded one, nor out of a .proxy() route', async () => {
    const app = create().use(httpProxyPlugin, { routes: { '/api': target } })
      .controller(route('/api/admin').use([deny]).handler(({ response }) => response.success({})))
      .controller(route('/files/*').proxy(target).handler(({ response }) => response.success({})))
    await listen(app)
    const raw = (path: string) => new Promise<string>((resolve, reject) => {
      const socket = connect(portOf(app), '127.0.0.1', () => socket.write(`GET ${path} HTTP/1.1\r\nHost: app\r\nConnection: close\r\n\r\n`))
      let text = ''
      socket.on('data', (chunk) => { text += chunk.toString() })
      socket.on('close', () => resolve(text.slice(9, 12)))
      socket.on('error', reject)
    })
    expect(await raw('/api/x/../admin')).toBe('403')
    expect(await raw('/api/%2e/admin')).toBe('403')
    expect(await raw('/files/../internal')).toBe('403')
    expect(reached).toEqual([])
    expect(await raw('/api/x/../open')).toBe('200')
    expect(await raw('/files/a/../b')).toBe('200')
    expect(reached).toEqual(['GET /open', 'GET /files/b'])
  })

  test('another spelling of a guarded route is refused, whatever the prefix', async () => {
    const app = create().use(httpProxyPlugin, { routes: { '/': target, '/api': target } })
      .controller(route('/admin').use([deny]).handler(({ response }) => response.success({})))
      .controller(route('/api/secret').use([deny]).handler(({ response }) => response.success({})))
      .controller(route('/files/:name').proxy(target).handler(({ response }) => response.success({})))
      .controller(route('/files/private').use([deny]).handler(({ response }) => response.success({})))
    await listen(app)
    const raw = (method: string, path: string) => new Promise<string>((resolve, reject) => {
      const socket = connect(portOf(app), '127.0.0.1', () => socket.write(`${method} ${path} HTTP/1.1\r\nHost: app\r\nConnection: close\r\n\r\n`))
      let text = ''
      socket.on('data', (chunk) => { text += chunk.toString() })
      socket.on('close', () => resolve(text.slice(9, 12)))
      socket.on('error', reject)
    })
    for (const path of ['/admin', '/api/secret', '/files/private']) expect([path, await raw('GET', path)]).toEqual([path, '401'])
    const spellings = [
      '/%61dmin', '//admin', '/admin/', '/admin//', '/%61dmin/?q=1', '/api/%73ecret', '/api//secret', '/api/secret/',
      '/api%2Fsecret', '/api/x%2F..%2Fsecret', '/api/%5Csecret', '/files/privat%65'
    ]
    // 401 when the app itself matches the spelling with the guarded route, 403 when only the upstream would.
    for (const path of spellings) expect([path, await raw('GET', path)]).toEqual([path, expect.stringMatching(/^40[13]$/)])
    expect(await raw('HEAD', '//admin')).toBe('403')
    expect(reached).toEqual([])

    // Paths that lead to no other route reach the upstream as the client wrote them.
    for (const path of ['/open/', '/api/a%20b', '/a%3Fb', '/files/a%2Db']) expect([path, await raw('GET', path)]).toEqual([path, '200'])
    expect(reached).toEqual(['GET /open/', 'GET /a%20b', 'GET /a%3Fb', 'GET /files/a%2Db'])
  })

  test('auth and rate limit apply although the proxy is registered first', async () => {
    const app = create()
      .use(httpProxyPlugin, { routes: { '/limited': target } })
      .use(authPlugin, { strategies: [new HeaderStrategy()] })
      .use(rateLimitPlugin, { limit: 1, window: 60_000 })
      .controller(route('/me').auth().proxy(target).handler(({ response }) => response.success({})))
    const url = await listen(app)
    expect((await fetch(`${url}/me`)).status).toBe(401)
    expect(reached).toEqual([])
    expect((await fetch(`${url}/me`, { headers: { 'x-user': 'ana' } })).status).toBe(200)
    expect((await fetch(`${url}/limited/a`)).status).toBe(429)
    expect(reached).toEqual(['GET /me'])
  })

  test('listen() refuses a .proxy() route whose body would not be validated', async () => {
    const schema = create().use(httpProxyPlugin).controller(route('/a').schema(z.object({ id: z.string() })).proxy(target).handler(({ response }) => response.success({})))
    await expect(listen(schema)).rejects.toThrow('Route "/a" combines .proxy() with .schema()')
    const multipart = create().use(multipartPlugin).use(httpProxyPlugin).controller(route('/b').multipart({ file: { required: true } }).proxy(target).handler(({ response }) => response.success({})))
    await expect(listen(multipart)).rejects.toThrow('Route "/b" combines .proxy() with .multipart()')
  })
})
