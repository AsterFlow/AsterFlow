import { describe, expect, test } from 'bun:test'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { CorsPolicy, type CorsOptions, type CorsRequest } from '../plugins/cors/src/index'
import { RateLimitHeaders } from '../plugins/rate-limit/src/controllers/RateLimitHeaders'
import { RateLimitPolicy } from '../plugins/rate-limit/src/controllers/RateLimitPolicy'
import { MemoryStore, RateLimiter, type RateLimitConfig } from '../plugins/rate-limit/src/index'

const policy = (options: Partial<CorsOptions> = {}) => new CorsPolicy({ ...CorsPolicy.DEFAULTS, ...options })

function req(headers: Record<string, string> = {}, method = 'GET', raw: unknown = {}): CorsRequest {
  return new Request(raw as never, {
    getBody: () => undefined,
    getHeaders: () => headers,
    getMethod: () => method,
    getPathname: () => '/'
  }) as CorsRequest
}

const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

describe('CorsPolicy fast paths', () => {
  test('resolve() is synchronous for list/any/reflect and sync matchers; async only for thenable matchers', async () => {
    const r = req({ origin: 'https://a.test' })
    expect(policy({ origin: ['https://a.test'] }).resolve(r)).toMatchObject({ 'Access-Control-Allow-Origin': 'https://a.test' })
    expect(policy().resolve(r)).toMatchObject({ 'Access-Control-Allow-Origin': '*' })
    expect(policy({ origin: () => true }).resolve(r)).toMatchObject({ 'Access-Control-Allow-Origin': 'https://a.test' })
    const pending = policy({ origin: async () => true }).resolve(r)
    expect(pending).toBeInstanceOf(Promise)
    expect(await pending).toMatchObject({ 'Access-Control-Allow-Origin': 'https://a.test' })
  })

  test('a matcher result whose `then` getter throws refuses the origin', () => {
    const hostile = { get then(): never { throw new Error('boom') } }
    const errors: unknown[] = []
    const p = policy({ origin: () => hostile as never })
    expect(p.resolve(req({ origin: 'https://a.test' }), { error: (...args: unknown[]) => errors.push(args) })).toEqual({ Vary: 'Origin' })
    expect(errors).toHaveLength(1)
  })

  test('list origin cache: same verdicts on repeat, malformed origins refused, bounded under spraying', async () => {
    const p = policy({ origin: ['https://a.test', 'null', /^https:\/\/x\d\.test$/] })
    for (let round = 0; round < 2; round++) {
      expect(await p.allowOrigin(req({ origin: 'https://a.test' }))).toBe('https://a.test')
      expect(await p.allowOrigin(req({ origin: 'https://x1.test' }))).toBe('https://x1.test')
      expect(await p.allowOrigin(req({ origin: 'null' }))).toBe('null')
      expect(await p.allowOrigin(req({ origin: 'https://b.test' }))).toBeNull()
      expect(await p.allowOrigin(req({ origin: 'https://a.test/path' }))).toBeNull()
    }
    for (let index = 0; index < 600; index++) await p.allowOrigin(req({ origin: `https://s${index}.test` }))
    expect(await p.allowOrigin(req({ origin: 'https://a.test' }))).toBe('https://a.test')
    expect(await p.allowOrigin(req({ origin: 'https://x2.test' }))).toBe('https://x2.test')
  })

  test('applyTo fast path writes in place and normalizes a non-canonical Vary value', () => {
    const response = new AsterResponse()
    response.setHeader('Content-Type', 'text/plain')
    CorsPolicy.applyTo(response, { 'Access-Control-Allow-Origin': '*', Vary: 'Origin, origin' })
    expect(response.context.header).toEqual({ 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*', Vary: 'Origin' })

    const empty = new AsterResponse()
    CorsPolicy.applyTo(empty, { 'Access-Control-Allow-Origin': '*', Vary: ' , ' })
    expect(empty.context.header).toEqual({ 'Access-Control-Allow-Origin': '*' })

    const noVary = new AsterResponse()
    CorsPolicy.applyTo(noVary, { 'Access-Control-Allow-Origin': '*' })
    expect(noVary.context.header).toEqual({ 'Access-Control-Allow-Origin': '*' })
  })

  test('applyTo falls back to the merge with a lowercase `vary` key or handler CORS headers', () => {
    const lower = new AsterResponse()
    CorsPolicy.applyTo(lower, { 'Access-Control-Allow-Origin': '*', vary: 'Origin' })
    expect(lower.context.header).toEqual({ 'Access-Control-Allow-Origin': '*', Vary: 'Origin' })

    const handler = new AsterResponse()
    handler.setHeader('access-control-allow-origin', 'https://evil.test')
    handler.setHeader('vary', 'Accept')
    CorsPolicy.applyTo(handler, { Vary: 'Origin' })
    expect(handler.context.header).toEqual({ Vary: 'Accept, Origin' })
  })

  test('the Vary memo stays bounded', () => {
    for (let index = 0; index < 100; index++) {
      const response = new AsterResponse()
      CorsPolicy.applyTo(response, { Vary: `X-${index}` })
      expect(response.context.header).toEqual({ Vary: `X-${index}` })
    }
  })
})

describe('RateLimiter fast paths', () => {
  const makeLimiter = (config: Partial<RateLimitConfig> = {}) => new RateLimiter({ ...RateLimitPolicy.DEFAULTS, staggerWindows: false, ...config })

  test('handle() is synchronous with the own MemoryStore and no skip/keyGenerator', () => {
    const limiter = makeLimiter({ limit: 1 })
    const request = req({}, 'GET', { ip: '1.1.1.1' })
    expect(limiter.handle({ request, response: new AsterResponse(), logger: logger as never })).toBeUndefined()
    const second = limiter.handle({ request: req({}, 'GET', { ip: '1.1.1.1' }), response: new AsterResponse(), logger: logger as never })
    expect(second).toBeInstanceOf(AsterResponse)
    expect((second as AsterResponse).getStatus()).toBe(429)
  })

  test('sync path: a store failure (non-finite sliding ttl) follows failOpen', () => {
    const limiter = makeLimiter({ window: 1e308, algorithm: 'sliding-window', failOpen: false, clock: () => 0 })
    const response = limiter.handle({ request: req({}, 'GET', { ip: '1.1.1.1' }), response: new AsterResponse(), logger: logger as never })
    expect((response as AsterResponse).getStatus()).toBe(503)
  })

  test('async store: rejection becomes 503 with failOpen false; results still validated', async () => {
    const store = { increment: () => Promise.reject(new Error('down')), get: () => undefined, reset: () => {} }
    const limiter = makeLimiter({ store, failOpen: false })
    const response = await limiter.handle({ request: req({}, 'GET', { ip: '1.1.1.1' }), response: new AsterResponse(), logger: logger as never })
    expect(response?.getStatus()).toBe(503)
    const bad = makeLimiter({ store: { increment: () => '1' as never, get: () => undefined, reset: () => {} } })
    await expect(bad.consume('k')).rejects.toThrow('must return an integer')
  })

  test('sliding window with the own store reads the previous window at the same instant', async () => {
    let now = 0
    const limiter = makeLimiter({ limit: 10, window: 60_000, algorithm: 'sliding-window', clock: () => now })
    for (let index = 0; index < 10; index++) await limiter.consume('k')
    now = 90_000
    expect(await limiter.consume('k')).toMatchObject({ allowed: true, remaining: 4, count: 1 })
  })

  test('MemoryStore accepts the caller time; omitted it reads its clock', () => {
    const store = new MemoryStore({ clock: () => 1_000 })
    expect(store.increment('a', 10, 0)).toBe(1)
    expect(store.get('a', 5)).toBe(1)
    expect(store.get('a')).toBeUndefined()
  })

  test('escape: untouched without `%`/`|`, escaped otherwise', () => {
    expect(RateLimitPolicy.escape('10.0.0.1')).toBe('10.0.0.1')
    expect(RateLimitPolicy.escape('a|b%c')).toBe('a%7Cb%25c')
    expect(RateLimitPolicy.escape('a%')).toBe('a%25')
  })

  test('headers are written in one batch, keeping the previous order', async () => {
    const limiter = makeLimiter({ limit: 0, headers: 'draft-6', legacyHeaders: true })
    const result = await limiter.consume('k')
    const response = RateLimitHeaders.apply(new AsterResponse(), result, limiter.global, limiter.headerOptions)
    expect(Object.keys(response.context.header)).toEqual([
      'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'RateLimit-Policy',
      'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset', 'Retry-After'
    ])
  })
})
