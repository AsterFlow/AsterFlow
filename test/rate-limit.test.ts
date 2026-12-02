import { beforeEach, describe, expect, test } from 'bun:test'
import { z } from 'zod'
import { AsterFlow, Logger, type LogDetails, type LogLevel } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Plugin } from '../packages/plugin/src/index'
import { createFastifyRequest, createNodeRequest, Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { Method, RouteInspector } from '../packages/router/src/index'
import {
  MemoryStore,
  rateLimitPlugin,
  type RateLimitConfig,
  type RateLimitStore
} from '../plugins/rate-limit/src/index'

/** Logger that stores the lines instead of printing them (children inherit the class). */
class CaptureLogger extends Logger {
  static records: { level: LogLevel, scope: string, message: string, details?: LogDetails }[] = []
  protected override write(level: LogLevel, message: string, details?: LogDetails): void {
    CaptureLogger.records.push({ level, scope: this.scope, message, details })
  }
}

const logs = (level: LogLevel) => CaptureLogger.records.filter((record) => record.level === level && record.scope.endsWith('rate-limit'))

let now = 0
const clock = () => now
let handled = 0

beforeEach(() => {
  now = 0
  handled = 0
  CaptureLogger.records = []
})

const driver = new Adapter({ runtime: Runtime.Node, listen: () => {} })

const routes = [
  new Method({ path: '/hello' }).handler(({ request, response }) => response.success({ remaining: request.rateLimit?.remaining ?? null, key: request.rateLimit?.key ?? null })),
  new Method({ path: '/count' }).handler(({ response }) => {
    handled++
    return response.success({ handled })
  }),
  new Method({ path: '/strict' }).rateLimit({ limit: 1, window: 10_000 }).handler(({ response }) => response.success({ ok: true })),
  new Method({ path: '/strict-twin' }).rateLimit({ limit: 1, window: 10_000 }).handler(({ response }) => response.success({ ok: true })),
  new Method({ path: '/per-user' })
    .rateLimit({ limit: 1, window: 10_000, keyGenerator: (request) => request.getHeaders()['x-user'] })
    .handler(({ request, response }) => response.success({ key: request.rateLimit?.key ?? null })),
  new Method({ path: '/free' }).rateLimit(false).handler(({ request, response }) => response.success({ limited: 'rateLimit' in request })),
  new Method({ path: '/boom' }).handler(() => { throw new Error('boom') }),
  new Method({ path: '/validate', methods: ['post'] }).schema(z.object({ name: z.string() })).handler(({ response }) => response.success({ ok: true })),
  // Global: resets its own quota via the mixin's typed helper.
  new Method({ path: '/reset' }).handler(async ({ request, response }) => {
    await request.resetRateLimit?.()
    return response.success({ ok: true })
  }),
  // Own policy: `resetRateLimit()` must reset THIS route's counter, not the global one.
  new Method({ path: '/login' }).rateLimit({ limit: 1, window: 10_000 }).handler(async ({ request, response }) => {
    if (request.getHeaders()['x-ok'] === '1') await request.resetRateLimit?.()
    return response.success({ ok: true })
  }),
  // Via the context limiter, with the result (identifies the route's counter).
  new Method({ path: '/login-ctx' }).rateLimit({ limit: 1, window: 10_000 }).handler(async (args) => {
    await args.instance.plugin(rateLimitPlugin)!.rateLimiter.reset(args.request.rateLimit!)
    return args.response.success({ ok: true })
  })
]

function makeApp(config: Partial<RateLimitConfig> = {}) {
  // `staggerWindows: false` keeps the header values exact; the offset has its own test.
  let app = new AsterFlow({ driver, logger: new CaptureLogger() }).use(rateLimitPlugin, { clock, staggerWindows: false, ...config })
  for (const route of routes) app = app.controller(route) as typeof app
  return app
}

type App = ReturnType<typeof makeApp>

async function listen(app: App) {
  await Reflect.apply(app.listen, app, [{}])
  return app
}

interface CallInit {
  method?: string
  headers?: Record<string, string>
  raw?: unknown
  body?: unknown
  ip?: string
}

async function call(app: App, path = '/hello', init: CallInit = {}): Promise<AsterResponse> {
  const raw = 'raw' in init ? init.raw : { socket: { remoteAddress: '10.0.0.1' } }
  const request = new (app.classes.get(Request))(raw as never, {
    getBody: () => init.body,
    getHeaders: () => init.headers ?? {},
    getMethod: () => init.method ?? 'GET',
    getPathname: () => path,
    ...('ip' in init ? { getIp: () => init.ip } : {})
  })
  return (await app.driver.dispatch(request as never, (response) => response))!
}

const header = (response: AsterResponse, name: string) => (response.context.header as Record<string, string>)[name]
const status = async (app: App, path?: string, init?: CallInit) => (await call(app, path, init)).getStatus()

describe('rate-limit plugin', () => {
  test('allows up to the limit, then answers 429 until the window ends', async () => {
    const app = await listen(makeApp({ limit: 2, window: 60_000 }))

    const first = await call(app)
    expect(first.getStatus()).toBe(200)
    expect(first.body).toEqual({ remaining: 1, key: '10.0.0.1' })
    expect(header(first, 'RateLimit-Policy')).toBe('"default";q=2;w=60')
    expect(header(first, 'RateLimit')).toBe('"default";r=1;t=60')

    now = 1_000
    const second = await call(app)
    expect(header(second, 'RateLimit')).toBe('"default";r=0;t=59')

    now = 2_500
    const third = await call(app)
    expect(third.getStatus()).toBe(429)
    expect(third.body).toEqual({
      error: 'TOO_MANY_REQUESTS',
      code: 'RATE_LIMITED',
      message: 'Too many requests, please try again later.',
      details: { limit: 2, windowMs: 60_000, retryAfter: 58 }
    })
    expect(header(third, 'Retry-After')).toBe('58')
    expect(header(third, 'RateLimit')).toBe('"default";r=0;t=58')

    now = 60_000
    expect(await status(app)).toBe(200)
  })

  test('a 429 short-circuits: the handler does not run', async () => {
    const app = await listen(makeApp({ limit: 1 }))
    expect(await status(app, '/count')).toBe(200)
    const refused = await call(app, '/count')
    expect(refused.getStatus()).toBe(429)
    expect(handled).toBe(1)
  })

  test('different clients get separate buckets', async () => {
    const app = await listen(makeApp({ limit: 1 }))
    expect(await status(app)).toBe(200)
    expect(await status(app)).toBe(429)
    expect(await status(app, '/hello', { raw: { socket: { remoteAddress: '10.0.0.2' } } })).toBe(200)
    expect(await status(app, '/hello', { raw: { ip: '10.0.0.3' } })).toBe(200)
  })

  test('IPv6 clients in the same /56 share one bucket', async () => {
    const app = await listen(makeApp({ limit: 1 }))
    const first = await call(app, '/hello', { raw: { socket: { remoteAddress: '2001:db8:abcd:1201::1' } } })
    expect(first.body).toEqual({ remaining: 0, key: '2001:db8:abcd:1200::/56' })
    expect(await status(app, '/hello', { raw: { socket: { remoteAddress: '2001:db8:abcd:12ff::2' } } })).toBe(429)
    expect(await status(app, '/hello', { raw: { socket: { remoteAddress: '2001:db8:abcd:1301::1' } } })).toBe(200)
  })

  test('ipv6Subnet: 64 makes addresses in the same /64 share one counter (key rotation)', async () => {
    const app = await listen(makeApp({ limit: 1, ipv6Subnet: 64 }))
    const first = await call(app, '/hello', { raw: { socket: { remoteAddress: '2001:db8:abcd:1201::1' } } })
    expect(first.body).toEqual({ remaining: 0, key: '2001:db8:abcd:1201::/64' })
    expect(await status(app, '/hello', { raw: { socket: { remoteAddress: '2001:db8:abcd:1201:dead:beef:1:2' } } })).toBe(429)
    expect(await status(app, '/hello', { raw: { socket: { remoteAddress: '2001:db8:abcd:1202::1' } } })).toBe(200)
  })

  test('the adapter getIp() (e.g. Bun server.requestIP) is preferred over the raw object', async () => {
    const app = await listen(makeApp({ limit: 1 }))
    const viaIp = await call(app, '/hello', { raw: new globalThis.Request('http://local/hello'), ip: '7.7.7.7' })
    expect(viaIp.body).toEqual({ remaining: 0, key: '7.7.7.7' })
    expect(await status(app, '/hello', { raw: { socket: { remoteAddress: '8.8.8.8' } }, ip: '7.7.7.7' })).toBe(429)
  })

  test('unknown paths are counted and the 404 carries the headers', async () => {
    const app = await listen(makeApp({ limit: 1 }))
    const missing = await call(app, '/missing')
    expect(missing.getStatus()).toBe(404)
    expect(header(missing, 'RateLimit')).toBe('"default";r=0;t=60')
    expect(await status(app, '/missing')).toBe(429)
  })

  test('500 and 422 responses keep the headers', async () => {
    const app = await listen(makeApp({ limit: 10 }))
    const failed = await call(app, '/boom')
    expect(failed.getStatus()).toBe(500)
    expect(header(failed, 'RateLimit')).toBe('"default";r=9;t=60')

    const invalid = await call(app, '/validate', { method: 'POST', body: { name: 1 } })
    expect(invalid.getStatus()).toBe(422)
    expect(header(invalid, 'RateLimit')).toBe('"default";r=8;t=60')
  })

  test('a route override has its own bucket and name; false disables limiting', async () => {
    const app = await listen(makeApp({ limit: 5 }))
    const strict = await call(app, '/strict')
    expect(strict.getStatus()).toBe(200)
    // Name derived from the route: does not collide with the global `"default"` policy.
    expect(header(strict, 'RateLimit-Policy')).toBe('"default:get:/strict";q=1;w=10')
    expect(await status(app, '/strict')).toBe(429)
    // Same options, different route: own counter.
    expect(await status(app, '/strict-twin')).toBe(200)
    // The global one was not consumed by the routes with an override.
    expect(header(await call(app), 'RateLimit')).toBe('"default";r=4;t=60')

    for (let i = 0; i < 10; i++) {
      const free = await call(app, '/free')
      expect(free.getStatus()).toBe(200)
      expect(free.body).toEqual({ limited: false })
      expect(header(free, 'RateLimit')).toBeUndefined()
    }
  })

  test('a route-level keyGenerator keys by user, not by IP', async () => {
    const app = await listen(makeApp({ limit: 5 }))
    const alice = await call(app, '/per-user', { headers: { 'x-user': 'alice' } })
    expect(alice.body).toEqual({ key: 'alice' })
    expect(await status(app, '/per-user', { headers: { 'x-user': 'alice' } })).toBe(429)
    // Same IP, another user: separate counter.
    expect(await status(app, '/per-user', { headers: { 'x-user': 'bob' } })).toBe(200)
  })

  test('skip (sync and async) bypasses counting and headers', async () => {
    const sync = await listen(makeApp({ limit: 0, skip: (request) => request.getHeaders()['x-skip'] === '1' }))
    const skipped = await call(sync, '/hello', { headers: { 'x-skip': '1' } })
    expect(skipped.getStatus()).toBe(200)
    expect(header(skipped, 'RateLimit')).toBeUndefined()
    expect(await status(sync)).toBe(429)

    const seen: (string | undefined)[] = []
    const async = await listen(makeApp({ limit: 0, skip: async (_request, route) => { seen.push(route?.path); return true } }))
    expect(await status(async, '/missing')).toBe(404)
    expect(await status(async, '/hello')).toBe(200)
    expect(seen).toEqual([undefined, '/hello'])
  })

  test('custom keyGenerator keys the bucket; no key is a deliberate exemption (debug log, no address warning)', async () => {
    const app = await listen(makeApp({ limit: 1, keyGenerator: (request) => request.getHeaders()['x-api-key'] }))
    expect(await status(app, '/hello', { headers: { 'x-api-key': 'a' } })).toBe(200)
    expect(await status(app, '/hello', { headers: { 'x-api-key': 'a' } })).toBe(429)
    expect(await status(app, '/hello', { headers: { 'x-api-key': 'b' } })).toBe(200)

    const anonymous = await call(app)
    expect(anonymous.getStatus()).toBe(200)
    expect(header(anonymous, 'RateLimit')).toBeUndefined()
    await call(app)
    expect(logs('warn')).toHaveLength(0)
    expect(logs('debug').filter((record) => record.message === 'keyGenerator returned no key; request not rate limited')).toHaveLength(2)
  })

  describe('requests without a client address (onMissingKey)', () => {
    const noAddress = [new globalThis.Request('http://local/hello'), undefined, { socket: {} }]

    test('shared (default): counted in one common bucket, never let through uncounted', async () => {
      const app = await listen(makeApp({ limit: 2 }))
      const statuses: number[] = []
      for (const raw of noAddress) statuses.push((await call(app, '/count', { raw })).getStatus())
      expect(statuses).toEqual([200, 200, 429])
      expect(handled).toBe(2)
      expect(logs('warn')).toHaveLength(1)
      expect(logs('warn')[0]?.message).toContain('onMissingKey "shared"')
      // Clients with an address have their own counter.
      expect(await status(app)).toBe(200)
    })

    test('reject answers 400 and skips the handler', async () => {
      const app = await listen(makeApp({ onMissingKey: 'reject' }))
      const refused = await call(app, '/count', { raw: undefined })
      expect(refused.getStatus()).toBe(400)
      expect(refused.body).toEqual({ error: 'BAD_REQUEST', code: 'RATE_LIMIT_NO_KEY', message: 'Unable to identify the client' })
      expect(handled).toBe(0)
    })

    test('allow lets the request through without counting, with a single warning', async () => {
      const app = await listen(makeApp({ limit: 0, onMissingKey: 'allow' }))
      for (const raw of noAddress) expect(await status(app, '/hello', { raw })).toBe(200)
      expect(logs('warn')).toHaveLength(1)
    })

    test('a destroyed socket short-circuits (499) in every mode: the handler never runs uncounted', async () => {
      for (const onMissingKey of ['shared', 'reject', 'allow'] as const) {
        const app = await listen(makeApp({ onMissingKey }))
        const gone = await call(app, '/count', { raw: { socket: { destroyed: true } } })
        expect(gone.getStatus()).toBe(499)
        expect(gone.body).toEqual({ error: 'CLIENT_CLOSED_REQUEST', code: 'CLIENT_CLOSED_REQUEST', message: 'Client closed the connection' })
        expect(await status(app, '/count', { raw: { destroyed: true } })).toBe(499)
      }
      expect(handled).toBe(0)
    })
  })

  test('client disconnect during an async skip does not bypass the limit (address read before any await)', async () => {
    let open = true
    // As on Node: `remoteAddress` disappears when the client closes the socket.
    const socket = {
      get remoteAddress() { return open ? '3.3.3.3' : undefined },
      get destroyed() { return !open }
    }
    const app = await listen(makeApp({
      limit: 1,
      skip: async () => {
        await Promise.resolve()
        open = false
        return false
      }
    }))
    const dispatch = async () => {
      open = true
      const request = createNodeRequest({ socket, headers: {}, method: 'GET', url: '/count' } as never, app.classes.get(Request))
      return (await app.driver.dispatch(request as never, (response) => response))!
    }
    const first = await dispatch()
    expect(first.getStatus()).toBe(200)
    expect(header(first, 'RateLimit')).toBe('"default";r=0;t=60')
    for (let i = 0; i < 5; i++) expect((await dispatch()).getStatus()).toBe(429)
    expect(handled).toBe(1)
  })

  describe('throwing skip / keyGenerator follow failOpen', () => {
    const failing: [string, Partial<RateLimitConfig>][] = [
      ['skip (async reject)', { skip: async () => { throw new Error('db down') } }],
      ['keyGenerator (sync throw)', { keyGenerator: () => { throw new Error('db down') } }]
    ]

    for (const [label, config] of failing) {
      test(`${label}: fail open lets the request through without headers`, async () => {
        const app = await listen(makeApp({ limit: 0, ...config }))
        const passed = await call(app, '/count')
        expect(passed.getStatus()).toBe(200)
        expect(handled).toBe(1)
        expect(header(passed, 'RateLimit')).toBeUndefined()
        expect(logs('error')).toHaveLength(1)
        expect(logs('error')[0]?.message).toBe('Rate limit key resolution failed')
        expect(logs('error')[0]?.details).toMatchObject({ 'Fail Open': true })
      })

      test(`${label}: fail closed answers 503 and skips the handler`, async () => {
        const app = await listen(makeApp({ limit: 0, failOpen: false, ...config }))
        const refused = await call(app, '/count')
        expect(refused.getStatus()).toBe(503)
        expect(refused.body).toEqual({ error: 'SERVICE_UNAVAILABLE', code: 'RATE_LIMIT_KEY_ERROR', message: 'Rate limit unavailable' })
        expect(header(refused, 'Retry-After')).toBe('1')
        expect(header(refused, 'RateLimit')).toBeUndefined()
        expect(handled).toBe(0)
        expect(logs('error')[0]?.details).toMatchObject({ 'Fail Open': false })
      })
    }
  })

  describe('trustProxy', () => {
    test('keys by the X-Forwarded-For entry of the trusted hop', async () => {
      const app = await listen(makeApp({ limit: 1, trustProxy: 1 }))
      const viaProxy = (ip: string) => status(app, '/hello', { headers: { 'x-forwarded-for': `6.6.6.6, ${ip}` } })
      expect(await viaProxy('1.1.1.1')).toBe(200)
      expect(await viaProxy('1.1.1.1')).toBe(429)
      expect(await viaProxy('2.2.2.2')).toBe(200)
      expect(await status(app)).toBe(200)
    })

    test('a client-injected Forwarded header is ignored when the proxy writes X-Forwarded-For', async () => {
      const app = await listen(makeApp({ limit: 1, trustProxy: 1 }))
      for (const [index, spoof] of ['9.9.9.1', '9.9.9.2', '9.9.9.3'].entries()) {
        const response = await call(app, '/hello', { headers: { 'forwarded': `for=${spoof}`, 'x-forwarded-for': '5.5.5.5' } })
        expect(response.getStatus()).toBe(index === 0 ? 200 : 429)
      }
      // Without a valid XFF, it falls back to the socket, never to `Forwarded`.
      const fallback = await call(app, '/hello', { headers: { 'forwarded': 'for=9.9.9.9', 'x-forwarded-for': 'junk' } })
      expect(fallback.body).toEqual({ remaining: 0, key: '10.0.0.1' })
    })

    test('proxyHeader: forwarded reads only RFC 7239', async () => {
      const app = await listen(makeApp({ limit: 1, trustProxy: true, proxyHeader: 'forwarded' }))
      const response = await call(app, '/hello', { headers: { 'forwarded': 'for="[2001:db8::1]:4711"', 'x-forwarded-for': '5.5.5.5' } })
      expect(response.body).toEqual({ remaining: 0, key: '2001:db8::/56' })
    })
  })

  test('store failures fail open by default and 503 when failOpen is false', async () => {
    const broken: RateLimitStore = {
      increment: () => Promise.reject(new Error('down')),
      get: () => undefined,
      reset: () => {}
    }
    const open = await listen(makeApp({ store: broken }))
    const passed = await call(open)
    expect(passed.getStatus()).toBe(200)
    expect(header(passed, 'RateLimit')).toBeUndefined()
    expect(logs('error')).toHaveLength(1)
    expect(logs('error')[0]?.message).toBe('Rate limit store failed')
    expect(logs('error')[0]?.details).toMatchObject({ 'Fail Open': true })

    const closed = await listen(makeApp({ store: broken, failOpen: false }))
    const refused = await call(closed, '/count')
    expect(refused.getStatus()).toBe(503)
    expect(refused.body).toMatchObject({ error: 'SERVICE_UNAVAILABLE', code: 'RATE_LIMIT_STORE_ERROR' })
    expect(header(refused, 'Retry-After')).toBe('1')
    expect(handled).toBe(0)
  })

  test('an invalid count from a custom store is a store failure (follows failOpen)', async () => {
    const stringly: RateLimitStore = { increment: () => '1' as never, get: () => undefined, reset: () => {} }
    const open = await listen(makeApp({ store: stringly }))
    const passed = await call(open)
    expect(passed.getStatus()).toBe(200)
    expect(header(passed, 'RateLimit')).toBeUndefined()
    expect(logs('error')[0]?.message).toBe('Rate limit store failed')

    const closed = await listen(makeApp({ store: stringly, failOpen: false }))
    expect((await call(closed)).body).toMatchObject({ code: 'RATE_LIMIT_STORE_ERROR' })
  })

  test('a failing store.get() in sliding-window mode also fails open', async () => {
    const store = new MemoryStore({ clock })
    const flaky: RateLimitStore = {
      increment: (key, ttl) => store.increment(key, ttl),
      get: () => Promise.reject(new Error('get down')),
      reset: (key) => store.reset(key)
    }
    const app = await listen(makeApp({ store: flaky, algorithm: 'sliding-window' }))
    expect(await status(app)).toBe(200)
    expect(logs('error')).toHaveLength(1)
    expect(logs('error')[0]?.message).toBe('Rate limit store failed')
    expect(logs('error')[0]?.details).toMatchObject({ 'Fail Open': true })
  })

  describe('resetting the quota from a handler', () => {
    test('request.resetRateLimit() clears the global counter', async () => {
      const app = await listen(makeApp({ limit: 1 }))
      // Each call resets its own quota, so it never reaches 429.
      for (let i = 0; i < 3; i++) expect(await status(app, '/reset')).toBe(200)
      expect(await status(app)).toBe(200)
      expect(await status(app)).toBe(429)
    })

    test('request.resetRateLimit() with the default staggerWindows: true', async () => {
      const app = await listen(makeApp({ limit: 1, staggerWindows: true }))
      // Instant where the offset window differs from the aligned one: the reset must use the offset.
      now = 59_000
      for (let i = 0; i < 3; i++) expect(await status(app, '/reset')).toBe(200)
      expect(await status(app)).toBe(200)
      expect(await status(app)).toBe(429)
    })

    test('request.resetRateLimit() clears the counter of the route policy', async () => {
      const app = await listen(makeApp({ limit: 100 }))
      for (let i = 0; i < 3; i++) expect(await status(app, '/login', { headers: { 'x-ok': '1' } })).toBe(200)
      expect(await status(app, '/login')).toBe(200)
      expect(await status(app, '/login')).toBe(429)
      // A global segue intacta.
      expect(header(await call(app), 'RateLimit')).toBe('"default";r=99;t=60')
    })

    test('the context rateLimiter.reset(result) uses the result policy', async () => {
      const app = await listen(makeApp({ limit: 100 }))
      for (let i = 0; i < 4; i++) expect(await status(app, '/login-ctx')).toBe(200)
      // Only the route's counter was reset: the global one is intact and another route was not affected.
      expect(header(await call(app), 'RateLimit')).toBe('"default";r=99;t=60')
      expect(await status(app, '/strict')).toBe(200)
      expect(await status(app, '/strict')).toBe(429)
    })

    test('resetRateLimit() is a no-op on a request without a result', async () => {
      const app = await listen(makeApp({ limit: 1 }))
      const request = new (app.classes.get(Request))({} as never, { getBody: () => undefined, getHeaders: () => ({}), getMethod: () => 'GET', getPathname: () => '/' })
      expect(await request.resetRateLimit?.()).toBeUndefined()
    })

    test('resetRateLimit() rejects a forged rateLimit result', async () => {
      const app = await listen(makeApp({ limit: 1 }))
      const request = new (app.classes.get(Request))({} as never, { getBody: () => undefined, getHeaders: () => ({}), getMethod: () => 'GET', getPathname: () => '/' })
      request.rateLimit = { limit: 1, remaining: 0, resetMs: 1000, key: 'x', policy: 'default' } as never
      expect(request.resetRateLimit?.()).rejects.toThrow('no owning limiter')
    })
  })

  for (const algorithm of ['fixed-window', 'sliding-window'] as const) {
    test(`${algorithm}: concurrent requests allow exactly the limit`, async () => {
      const app = await listen(makeApp({ limit: 2, algorithm }))
      const results = await Promise.all(Array.from({ length: 5 }, () => status(app, '/count')))
      expect(results.sort()).toEqual([200, 200, 429, 429, 429])
      expect(handled).toBe(2)
    })
  }

  describe('real adapter request factories', () => {
    test('node: the key is the IncomingMessage socket address', async () => {
      const app = await listen(makeApp({ limit: 1 }))
      const request = createNodeRequest({ socket: { remoteAddress: '4.4.4.4' }, headers: {}, method: 'GET', url: '/hello' } as never, app.classes.get(Request))
      const response = (await app.driver.dispatch(request as never, (sent) => sent))!
      expect(response.body).toEqual({ remaining: 0, key: '4.4.4.4' })
      expect(request.rateLimit?.key).toBe('4.4.4.4')
    })

    test('fastify: the key is the socket address, not request.ip (Fastify trustProxy has no effect)', async () => {
      const app = await listen(makeApp({ limit: 1 }))
      const fastifyRequest = {
        ip: '9.9.9.9',
        raw: { socket: { remoteAddress: '4.4.4.5' } },
        socket: { remoteAddress: '4.4.4.5' },
        headers: { 'x-forwarded-for': '9.9.9.9' },
        method: 'GET',
        url: '/hello'
      }
      const request = createFastifyRequest(fastifyRequest as never, app.classes.get(Request))
      const response = (await app.driver.dispatch(request as never, (sent) => sent))!
      expect(response.body).toEqual({ remaining: 0, key: '4.4.4.5' })
    })
  })

  for (const [title, hook, status] of [
    ['replaces the response', () => new AsterResponse().success({ replaced: true }), 200],
    ['throws', () => { throw new Error('boom') }, 500]
  ] as const) {
    test(`headers are on the response that is sent when the onSend of a later plugin ${title}`, async () => {
      const app = new AsterFlow({ driver, logger: new CaptureLogger() })
        .use(rateLimitPlugin, { clock, staggerWindows: false, limit: 2, window: 10_000, keyGenerator: () => 'client' })
        .use(Plugin.create({ name: 'later' }).on('onSend', hook))
      app.controller(new Method({ path: '/x' }).handler(({ response }) => response.success({ ok: true })))
      await Reflect.apply(app.listen, app, [{}])
      const response = await call(app as never, '/x')
      expect(response.getStatus()).toBe(status)
      expect(header(response, 'RateLimit')).toBe('"default";r=1;t=10')
    })
  }

  test('headers are written in onSend, so a response replaced by an earlier plugin still carries them', async () => {
    const replacer = Plugin.create({ name: 'replacer' }).on('onSend', () => new AsterResponse().success({ replaced: true }))
    let app = new AsterFlow({ driver, logger: new CaptureLogger() })
      .use(replacer)
      .use(rateLimitPlugin, { clock, staggerWindows: false, limit: 1 })
    for (const route of routes) app = app.controller(route) as typeof app
    await Reflect.apply(app.listen, app, [{}])

    const first = await call(app as never)
    expect(first.body).toEqual({ replaced: true })
    expect(header(first, 'RateLimit')).toBe('"default";r=0;t=60')
    const refused = await call(app as never)
    expect(header(refused, 'Retry-After')).toBe('60')
  })

  test('the default store is per app; a custom store can be shared', async () => {
    const first = await listen(makeApp({ limit: 1 }))
    const second = await listen(makeApp({ limit: 1 }))
    expect(await status(first)).toBe(200)
    expect(await status(second)).toBe(200)

    const store = new MemoryStore({ clock })
    const a = await listen(makeApp({ limit: 1, store }))
    const b = await listen(makeApp({ limit: 1, store }))
    expect(await status(a)).toBe(200)
    expect(await status(b)).toBe(429)
  })

  test('draft-6 and legacy headers', async () => {
    const app = await listen(makeApp({ limit: 3, headers: 'draft-6', legacyHeaders: true }))
    const response = await call(app)
    expect(header(response, 'RateLimit-Limit')).toBe('3')
    expect(header(response, 'RateLimit-Remaining')).toBe('2')
    expect(header(response, 'X-RateLimit-Reset')).toBe('60')
    expect(header(response, 'RateLimit')).toBeUndefined()
  })

  test('sliding window with draft-6 + legacy headers: 429 headers agree and the client is let back in', async () => {
    const app = await listen(makeApp({ limit: 2, window: 10_000, algorithm: 'sliding-window', headers: 'draft-6', legacyHeaders: true }))
    expect(await status(app)).toBe(200)
    expect(await status(app)).toBe(200)

    now = 12_000
    // 2 * 0.8 + 1 = 2.6 > 2: rejected. The next hit only fits when 2 * (10000 - e') / 10000 + 2 <= 2, i.e. e' = 10000.
    const refused = await call(app)
    expect(refused.getStatus()).toBe(429)
    const retryAfter = Number(header(refused, 'Retry-After'))
    expect(retryAfter).toBe(8)
    expect(header(refused, 'RateLimit-Reset')).toBe(String(retryAfter))
    expect(header(refused, 'X-RateLimit-Reset')).toBe(String(retryAfter))
    expect(header(refused, 'RateLimit-Remaining')).toBe('0')
    expect(refused.body).toMatchObject({ details: { limit: 2, windowMs: 10_000, retryAfter } })

    now += retryAfter * 1_000
    expect(await status(app)).toBe(200)
  })

  test('staggerWindows (default) spreads the window reset across clients', async () => {
    const app = await listen(makeApp({ limit: 1, window: 60_000, staggerWindows: true }))
    const resets = new Set<string>()
    for (const ip of ['10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.4']) {
      const response = await call(app, '/hello', { raw: { socket: { remoteAddress: ip } } })
      expect(response.getStatus()).toBe(200)
      resets.add(header(response, 'RateLimit')!)
    }
    expect(resets.size).toBeGreaterThan(1)

    // A client's window lasts exactly `window`, only offset.
    const t = Number(/t=(\d+)/.exec(header(await call(app, '/hello', { raw: { socket: { remoteAddress: '10.0.0.9' } } }), 'RateLimit')!)![1])
    expect(await status(app, '/hello', { raw: { socket: { remoteAddress: '10.0.0.9' } } })).toBe(429)
    now = t * 1_000
    expect(await status(app, '/hello', { raw: { socket: { remoteAddress: '10.0.0.9' } } })).toBe(200)
  })

  test('invalid configuration rejects listen() and invalid route options throw at definition', async () => {
    await expect(listen(makeApp({ limit: -1 }))).rejects.toThrow(TypeError)
    await expect(listen(makeApp({ proxyHeader: 'x-real-ip' as never }))).rejects.toThrow(TypeError)
    expect(() => new Method({ path: '/x' }).rateLimit({ limit: -1, window: 1_000 })).toThrow(TypeError)
  })
})

describe('route without path (fs style)', () => {
  test('mounted path-less route uses route:post:<mounted path>', async () => {
    const namespaces: (string | undefined)[] = []
    const route = new Method()
      .type(Method.POST)
      .rateLimit({ limit: 1, window: 60_000 })
      .handler(({ request, response }) => {
        namespaces.push(request.rateLimit?.namespace)
        return response.success({ ok: true })
      })
    RouteInspector.mount(route, '/login')
    const app = new AsterFlow({ driver, logger: new CaptureLogger() })
      .use(rateLimitPlugin, { clock, staggerWindows: false, limit: 100 })
      .controller(route)
    await Reflect.apply(app.listen, app, [{}])
    const send = async () => {
      const raw = { socket: { remoteAddress: '10.9.9.9' } }
      const request = new (app.classes.get(Request))(raw as never, {
        getBody: () => undefined, getHeaders: () => ({}), getMethod: () => 'POST', getPathname: () => '/login'
      })
      return (await app.driver.dispatch(request as never, (response) => response))!.getStatus()
    }
    expect(await send()).toBe(200)
    expect(await send()).toBe(429)
    expect(namespaces).toEqual(['route:post:/login'])
  })
})
