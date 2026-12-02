import { afterEach, describe, expect, test } from 'bun:test'
import type { Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import express from 'express'
import fastify from 'fastify'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters, type AnyAdapter } from '../packages/adapter/src/index'
import { Plugin } from '../packages/plugin/src/index'
import type { AsterRequest } from '../packages/request/src/index'
import { Method, Middleware } from '../packages/router/src/index'
import { authPlugin, AuthResult, AuthStrategy } from '../plugins/auth/src/index'
import { httpProxyPlugin } from '../plugins/http-proxy/src/index'
import { rateLimitPlugin } from '../plugins/rate-limit/src/index'
import { websocketPlugin } from '../plugins/websocket/src/index'

class MemoryLogger extends Logger {
  constructor(scope?: string, readonly lines: string[] = []) { super(scope) }
  protected override createChild(scope: string): this { return new MemoryLogger(scope, this.lines) as this }
  protected override write(level: string, message: string): void { this.lines.push(`${level}: ${message}`) }
}

/** What these tests use of an app, whatever its adapter. */
interface TestApp {
  use(plugin: unknown, config?: unknown): TestApp
  controller(route: unknown): TestApp
  listen(...args: unknown[]): Promise<void>
  close(options?: { force?: boolean }): Promise<void>
  driver: { server?: unknown }
}

const apps: TestApp[] = []
afterEach(async () => { for (const app of apps.splice(0)) await app.close({ force: true }) })

function create(driver: AnyAdapter, options: object = {}): { app: TestApp, logger: MemoryLogger } {
  const logger = new MemoryLogger()
  const app = new AsterFlow({ driver: driver as typeof adapters.node, logger, ...options }) as unknown as TestApp
  apps.push(app)
  return { app, logger }
}

/** Sends a handshake; resolves with what arrives until the socket closes, or with the 101. */
function handshake(app: TestApp, path: string, headers: Record<string, string> = {}): Promise<string> {
  const server = app.driver.server as Server & { port?: number }
  const port = server.port ?? (server.address() as AddressInfo).port
  return new Promise((resolve, reject) => {
    const extra = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join('')
    const socket = connect(port, '127.0.0.1', () => socket.write(`GET ${path} HTTP/1.1\r\nHost: app.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${extra}\r\n`))
    let text = ''
    socket.on('data', (chunk) => {
      text += chunk.toString()
      if (text.startsWith('HTTP/1.1 101')) socket.destroy()
      // Bun keeps the connection of a refused handshake open.
      else if (/\r\n\r\n[^]*\}$/.test(text)) socket.end()
    })
    socket.on('close', () => resolve(text))
    socket.on('error', reject)
  })
}
const status = (answer: string) => Number(answer.slice(9, 12))

const targets: Array<{ name: string, driver: AnyAdapter, args: () => unknown[] }> = [
  { name: 'node', driver: adapters.node, args: () => [{ port: 0, host: '127.0.0.1' }] },
  { name: 'express', driver: adapters.express, args: () => [express(), 0, '127.0.0.1'] },
  { name: 'fastify', driver: adapters.fastify, args: () => [fastify(), { port: 0, host: '127.0.0.1' }, () => {}] },
  { name: 'bun', driver: adapters.bun, args: () => [{ port: 0, hostname: '127.0.0.1' }] }
]

/** Identifies the user by the `x-user` header. */
class HeaderStrategy extends AuthStrategy<{ id: string }> {
  readonly name = 'header'
  readonly scheme = 'Header'
  authenticate(request: AsterRequest) {
    const id = request.getHeaders()['x-user']
    return id ? AuthResult.success({ id }) : AuthResult.skip()
  }
}

describe.each(targets)('guards of the handshake on $name', ({ driver, args }) => {
  test('a route middleware refuses the upgrade, or passes its context on', async () => {
    const opened: unknown[] = []
    const account = new Middleware({
      name: 'account',
      onRun: ({ request, response, next }) => {
        const user = request.getHeaders()['x-user']
        return user ? next({ user, room: request.url.getParams() }) : response.status(401).setCookie('a', '1').setCookie('b', '2').json({ code: 'NO_USER' })
      }
    })
    const { app } = create(driver)
    app.use(websocketPlugin).controller(new Method({ path: '/chat/:room' }).use([account]).ws({
      upgrade: (_request, context) => context,
      open(conn) { opened.push(conn.data) }
    }))
    await app.listen(...args())
    const refused = await handshake(app, '/chat/red')
    expect(status(refused)).toBe(401)
    expect(refused).toContain('{"code":"NO_USER"}')
    expect(refused.match(/^set-cookie: [ab]=/gim)).toHaveLength(2)
    expect(opened).toEqual([])
    expect(status(await handshake(app, '/chat/red', { 'x-user': 'ana' }))).toBe(101)
    expect(opened).toEqual([{ user: 'ana', room: { room: 'red' } }])
  })

  test('auth and rate limit of the route apply once per handshake, whatever the plugin order', async () => {
    const { app } = create(driver)
    let sent = 0
    const marker = Plugin.create({ name: 'marker' }).on('onSend', ({ response }) => { sent++; return response.setHeader('X-Sent', 'yes') })
    app.use(httpProxyPlugin, { routes: { '/private': 'http://127.0.0.1:1' } })
      .use(websocketPlugin).use(authPlugin, { strategies: [new HeaderStrategy()] }).use(rateLimitPlugin, { limit: 2, window: 60_000 }).use(marker)
      .controller(new Method({ path: '/private' }).auth().ws({}))
    await app.listen(...args())
    const anonymous = await handshake(app, '/private')
    expect(status(anonymous)).toBe(401)
    // A refusal is an ordinary response: the onSend hooks see it.
    expect(anonymous).toMatch(/x-sent: yes/i)
    expect(sent).toBe(1)
    expect(status(await handshake(app, '/private', { 'x-user': 'ana' }))).toBe(101)
    expect(status(await handshake(app, '/private', { 'x-user': 'ana' }))).toBe(101)
    expect(status(await handshake(app, '/private', { 'x-user': 'ana' }))).toBe(429)
  })

  test('only `true` or an object returned by the upgrade hook accepts', async () => {
    const results: Record<string, unknown> = { true: true, object: {}, false: false, undefined: undefined, null: null, number: 1, string: 'yes' }
    const { app } = create(driver)
    app.use(websocketPlugin).controller(new Method({ path: '/:result' }).ws({ upgrade: (request) => results[request.url.getPathname().slice(1)] as boolean }))
    await app.listen(...args())
    const answers: Record<string, number> = {}
    for (const name of Object.keys(results)) answers[name] = status(await handshake(app, `/${name}`))
    expect(answers).toEqual({ true: 101, object: 101, false: 401, undefined: 401, null: 401, number: 401, string: 401 })
  })

  test('a guard that throws answers 500 and opens nothing', async () => {
    const { app, logger } = create(driver)
    app.use(websocketPlugin).use(Plugin.create({ name: 'broken' }).on('onRequest', ({ request }) => {
      if (request.url.getPathname() === '/hook') throw new Error('store down')
    }))
      .controller(new Method({ path: '/hook' }).ws({}))
      .controller(new Method({ path: '/middleware' }).use([new Middleware({ name: 'broken', onRun: () => { throw new Error('store down') } })]).ws({}))
    await app.listen(...args())
    expect(status(await handshake(app, '/hook'))).toBe(500)
    expect(status(await handshake(app, '/middleware'))).toBe(500)
    expect(logger.lines.filter((line) => line.startsWith('error'))).not.toEqual([])
  })
})

test('the hooks of a handshake see the app trustProxy', async () => {
  const origins: unknown[] = []
  const { app } = create(adapters.node, { trustProxy: true })
  app.use(websocketPlugin).controller(new Method({ path: '/origin' }).ws({ upgrade: (request) => { origins.push(request.getOrigin()?.toString()); return true } }))
  await app.listen({ port: 0, host: '127.0.0.1' })
  await handshake(app, '/origin', { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'public.example' })
  expect(String(origins[0])).toStartWith('https://public.example')
})
