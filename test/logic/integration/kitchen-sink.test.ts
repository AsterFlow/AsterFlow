import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gunzipSync } from 'node:zlib'
import {
  createKitchenSink,
  KITCHEN_API_KEY,
  KITCHEN_EVENTS,
  KITCHEN_JWT_SECRET,
  type KitchenSinkApp
} from '../../../benchmark/apps/kitchen-sink/app'
import { JWT } from '../../../plugins/jwt/src/index'
import { KitchenNodeProcess } from '../../helpers/kitchen-node'
import { on, type RuntimeName } from '../../helpers/runtime'

type Listening = { listen: (options: object) => Promise<void> }

/** Starts the kitchen sink on `runtime` (port 0) and returns its origin. */
async function start(app: KitchenSinkApp, runtime: RuntimeName): Promise<string> {
  const listen = (on(app, runtime) as unknown as Listening).listen.bind(app)
  if (runtime === 'bun') {
    await listen({ port: 0, hostname: '127.0.0.1' })
    return (app.adapter.server as unknown as Bun.Server<unknown>).url.origin
  }
  await listen({ port: 0, hostname: '127.0.0.1' })
  return `http://127.0.0.1:${((app.adapter.server as unknown as HttpServer).address() as AddressInfo).port}`
}

const upstream = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: (request) => Response.json({ upstream: new URL(request.url).pathname, method: request.method })
})
afterAll(() => upstream.stop(true))

/** Starts the app in this process or in a Node one. Returns its origin and how to stop it. */
async function serve(target: RuntimeName | 'node process'): Promise<{ origin: string, stop: () => Promise<unknown> }> {
  if (target === 'node process') {
    const server = await KitchenNodeProcess.start(upstream.url.origin)
    return { origin: server.origin, stop: async () => expect(await server.stop()).toBe(0) }
  }
  const { app } = createKitchenSink({ proxyTarget: upstream.url.origin })
  return { origin: await start(app, target), stop: () => app.close({ force: true }) }
}

for (const target of ['bun', 'node', 'node process'] as const) {
  describe(`kitchen sink on ${target}`, () => {
    let server: Awaited<ReturnType<typeof serve>>
    let base = ''

    beforeAll(async () => {
      server = await serve(target)
      base = server.origin
    }, 30_000)
    afterAll(async () => { await server.stop() })

    test('hot routes: static, typed param and validated POST', async () => {
      expect(await (await fetch(`${base}/ping`)).json()).toEqual({ pong: true })
      expect(await (await fetch(`${base}/users/42`)).json()).toEqual({ id: 42 })
      const ok = await fetch(`${base}/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a', age: 1 }) })
      expect(await ok.json()).toEqual({ name: 'a', age: 1 })
      const bad = await fetch(`${base}/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '', age: -1 }) })
      expect(bad.status).toBe(422)
    })

    test('CRUD over every HTTP method', async () => {
      const json = { 'content-type': 'application/json' }
      expect((await fetch(`${base}/items/1`)).status).toBe(404)
      const put = await fetch(`${base}/items/1`, { method: 'PUT', headers: json, body: JSON.stringify({ name: 'x', qty: 2 }) })
      expect(put.status).toBe(201)
      const patch = await fetch(`${base}/items/1`, { method: 'PATCH', headers: json, body: JSON.stringify({ qty: 5 }) })
      expect(await patch.json()).toEqual({ name: 'x', qty: 5 })
      expect((await fetch(`${base}/items/2`, { method: 'PATCH', headers: json, body: '{}' })).status).toBe(404)
      expect(await (await fetch(`${base}/items/1`)).json()).toEqual({ name: 'x', qty: 5 })
      const head = await fetch(`${base}/items`, { method: 'HEAD' })
      expect(head.headers.get('x-items')).toBe('1')
      const options = await fetch(`${base}/items`, { method: 'OPTIONS' })
      expect(options.status).toBeLessThan(300)
      expect((await fetch(`${base}/items/1`, { method: 'DELETE' })).status).toBe(204)
      expect((await fetch(`${base}/items/1`, { method: 'DELETE' })).status).toBe(404)
      expect((await fetch(`${base}/items/abc`)).status).toBe(400)
    })

    test('streaming responses and raw request body', async () => {
      const sse = await fetch(`${base}/stream/sse`)
      expect(sse.headers.get('content-type')).toContain('text/event-stream')
      expect(await sse.text()).toBe('data: 0\n\ndata: 1\n\ndata: 2\n\n')
      expect(await (await fetch(`${base}/stream/bytes`)).text()).toBe('chunk-1;chunk-2')
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(1000))
          controller.enqueue(new Uint8Array(24))
          controller.close()
        }
      })
      const upload = await fetch(`${base}/stream/upload`, { method: 'POST', body, duplex: 'half' } as RequestInit)
      expect(await upload.json()).toEqual({ bytes: 1024, chunks: true })
    })

    test('hooks, mixin and the onRequest short-circuit', async () => {
      const mixin = await fetch(`${base}/kitchen/mixin`)
      expect(await mixin.json()).toEqual({ kitchen: true, via: 'mixin' })
      expect(mixin.headers.get('x-kitchen-hooks')).toBe('on')
      const blocked = await fetch(`${base}/kitchen/blocked`)
      expect(blocked.status).toBe(403)
      expect(await blocked.json()).toEqual({ blocked: true })
      const counts = await (await fetch(`${base}/kitchen/events`)).json() as Record<string, number>
      expect(counts.beforeInitialize).toBe(1)
      expect(counts.afterInitialize).toBe(1)
      for (const event of ['onRequest', 'onResponse', 'onSend', 'onFinal']) expect(counts[event]).toBeGreaterThan(0)
      expect(counts.beforeClose).toBe(0)
    })

    test('helmet, cors and compression headers', async () => {
      const response = await fetch(`${base}/kitchen/large`, { headers: { origin: 'https://app.kitchen.test', 'accept-encoding': 'gzip' }, decompress: false } as RequestInit)
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      expect(response.headers.get('access-control-allow-origin')).toBe('https://app.kitchen.test')
      expect(response.headers.get('content-encoding')).toBe('gzip')
      const text = gunzipSync(new Uint8Array(await response.arrayBuffer())).toString()
      expect(JSON.parse(text).text).toStartWith('kitchen ')
      const preflight = await fetch(`${base}/ping`, { method: 'OPTIONS', headers: { origin: 'https://app.kitchen.test', 'access-control-request-method': 'GET' } })
      expect(preflight.status).toBe(204)
      expect(preflight.headers.get('access-control-allow-credentials')).toBe('true')
    })

    test('cookies, session and CSRF', async () => {
      const cookies = await fetch(`${base}/cookies`, { headers: { cookie: 'theme=dark' } })
      expect(await cookies.json()).toEqual({ theme: 'dark' })
      expect(cookies.headers.getSetCookie().join(';')).toContain('seen=1')

      const first = await fetch(`${base}/session`, { method: 'POST' })
      expect(await first.json()).toEqual({ visits: 1 })
      const sid = first.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ')
      expect(await (await fetch(`${base}/session`, { method: 'POST', headers: { cookie: sid } })).json()).toEqual({ visits: 2 })

      const tokenResponse = await fetch(`${base}/csrf/token`)
      const { token } = await tokenResponse.json() as { token: string }
      const csrfCookie = tokenResponse.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ')
      expect((await fetch(`${base}/csrf/protected`, { method: 'POST' })).status).toBe(403)
      const accepted = await fetch(`${base}/csrf/protected`, { method: 'POST', headers: { cookie: csrfCookie, 'x-csrf-token': token } })
      expect(accepted.status).toBe(200)
    })

    test('rate limit, JWT and auth strategies', async () => {
      expect((await fetch(`${base}/limited`)).status).toBe(200)
      expect((await fetch(`${base}/limited`)).status).toBe(200)
      const limited = await fetch(`${base}/limited`)
      expect(limited.status).toBe(429)
      expect(limited.headers.get('retry-after')).not.toBeNull()

      const token = await new JWT({ secret: KITCHEN_JWT_SECRET, sign: { expiresIn: '15m' } }).sign({ sub: 'u1' })
      expect((await fetch(`${base}/jwt/me`)).status).toBe(401)
      expect(await (await fetch(`${base}/jwt/me`, { headers: { authorization: `Bearer ${token}` } })).json()).toEqual({ sub: 'u1' })
      expect(await (await fetch(`${base}/auth/me`, { headers: { authorization: `Bearer ${token}` } })).json()).toEqual({ id: 'u1', via: 'bearer' })
      expect(await (await fetch(`${base}/auth/me`, { headers: { 'x-api-key': KITCHEN_API_KEY } })).json()).toEqual({ id: 'service', via: 'apiKey' })
      expect((await fetch(`${base}/auth/me`, { headers: { 'x-api-key': 'nope' } })).status).toBe(401)
    })

    test('multipart upload and missing required file', async () => {
      const form = new FormData()
      form.append('note', 'hi')
      form.append('file', new Blob(['abcdef'], { type: 'text/plain' }), 'a.txt')
      expect(await (await fetch(`${base}/upload`, { method: 'POST', body: form })).json()).toEqual({ name: 'a.txt', size: 6, field: 'hi' })
      const empty = new FormData()
      empty.append('note', 'hi')
      expect((await fetch(`${base}/upload`, { method: 'POST', body: empty })).status).toBeGreaterThanOrEqual(400)
    })

    test('static files, fs routes, OpenAPI and proxy', async () => {
      const file = await fetch(`${base}/assets/hello.txt`)
      expect(await file.text()).toContain('kitchen sink static root')
      expect(file.headers.get('cache-control')).toContain('max-age=60')
      expect((await fetch(`${base}/assets/missing.txt`)).status).toBe(404)
      expect(await (await fetch(`${base}/fs/hello`)).json()).toEqual({ from: 'fs' })
      const spec = await (await fetch(`${base}/openapi.json`)).json() as { openapi: string, paths: Record<string, unknown> }
      expect(spec.openapi).toStartWith('3.')
      expect(Object.keys(spec.paths)).toContain('/items/{id}')
      expect(await (await fetch(`${base}/proxy/thing`)).json()).toEqual({ upstream: '/thing', method: 'GET' })
    })

    test('websocket upgrade, validated messages', async () => {
      const socket = new WebSocket(`${base.replace('http', 'ws')}/ws/lobby`)
      const messages: string[] = []
      const waiters: Array<() => void> = []
      socket.onmessage = (event) => { messages.push(String(event.data)); waiters.splice(0).forEach((wake) => wake()) }
      const next = async () => { while (messages.length === 0) await new Promise<void>((resolve) => waiters.push(resolve)); return JSON.parse(messages.shift()!) }
      await new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = () => reject(new Error('ws error')) })
      expect(await next()).toEqual({ room: 'lobby' })
      socket.send(JSON.stringify({ text: 'hey' }))
      expect(await next()).toEqual({ echo: 'hey' })
      socket.close()
    })

    test('error paths: thrown error, explicit status, unknown route', async () => {
      const boom = await fetch(`${base}/errors/throw`)
      expect(boom.status).toBe(500)
      const teapot = await fetch(`${base}/errors/teapot`)
      expect(teapot.status).toBe(418)
      expect(await teapot.text()).toBe('teapot')
      expect((await fetch(`${base}/nowhere`)).status).toBe(404)
      expect((await fetch(`${base}/ping`, { method: 'DELETE' })).status).toBeGreaterThanOrEqual(400)
    })
  })
}

describe('kitchen sink lifecycle', () => {
  test('all 8 hook events fire across start, a request and close', async () => {
    for (const runtime of ['bun', 'node'] as const) {
      const kitchen = createKitchenSink()
      const base = await start(kitchen.app, runtime)
      expect((await fetch(`${base}/ping`)).status).toBe(200)
      const proxyDown = await fetch(`${base}/proxy/x`)
      expect(proxyDown.status).toBe(502)
      await kitchen.app.close({ force: true })
      const counts = kitchen.events.snapshot()
      for (const event of KITCHEN_EVENTS) expect(counts[event]).toBeGreaterThan(0)
    }
  })
})
