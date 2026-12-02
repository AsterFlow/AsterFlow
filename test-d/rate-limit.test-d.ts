import type { Runtime } from '@asterflow/adapter'
import { AsterFlow } from 'asterflow'
import type { AsterRequest } from '@asterflow/request'
import { Method, type MethodClass, type RouteDefinition } from '@asterflow/router'
import {
  MemoryStore,
  RateLimiter,
  rateLimitPlugin,
  type RateLimitConfig,
  type RateLimitMissingKeyMode,
  type RateLimitOptions,
  type RateLimitRequest,
  type RateLimitResult,
  type RateLimitRoute,
  type RateLimitStore
} from '@asterflow/rate-limit'
import { describe, expect, test } from 'tstyche'

declare const request: RateLimitRequest
declare const result: RateLimitResult

describe('rate-limit types', () => {
  test('app.use accepts a partial config and rejects bad values', () => {
    new AsterFlow().use(rateLimitPlugin, { limit: 10, window: 1_000, trustProxy: 1, proxyHeader: 'forwarded', headers: 'draft-6', staggerWindows: false })
    new AsterFlow().use(rateLimitPlugin)
    expect(new AsterFlow().use).type.not.toBeCallableWith(rateLimitPlugin, { limit: 'x' })
    expect(new AsterFlow().use).type.not.toBeCallableWith(rateLimitPlugin, { headers: 'draft-7' })
    expect(new AsterFlow().use).type.not.toBeCallableWith(rateLimitPlugin, { algorithm: 'leaky-bucket' })
    expect(new AsterFlow().use).type.not.toBeCallableWith(rateLimitPlugin, { proxyHeader: 'x-real-ip' })
    expect(new AsterFlow().use).type.not.toBeCallableWith(rateLimitPlugin, { skip: true })
    new AsterFlow().use(rateLimitPlugin, { onMissingKey: 'reject' })
    expect(new AsterFlow().use).type.not.toBeCallableWith(rateLimitPlugin, { onMissingKey: 'drop' })
    expect<RateLimitConfig['onMissingKey']>().type.toBe<RateLimitMissingKeyMode>()
  })

  test('config callbacks and store', () => {
    new AsterFlow().use(rateLimitPlugin, {
      skip: async (_request, route) => route?.path === '/x',
      keyGenerator: () => undefined,
      store: new MemoryStore()
    })
    new AsterFlow().use(rateLimitPlugin, { keyGenerator: async (r) => r.getHeaders()['x-api-key'] })
    expect<Parameters<NonNullable<RateLimitConfig['skip']>>>().type.toBe<[request: RateLimitRequest, route?: RateLimitRoute]>()
    expect<ReturnType<NonNullable<RateLimitOptions['keyGenerator']>>>().type.toBe<string | undefined | Promise<string | undefined>>()
    expect<RateLimitConfig['store']>().type.toBe<RateLimitStore | undefined>()
    const custom: RateLimitStore = { increment: async () => 1, get: () => undefined, reset: () => {} }
    new AsterFlow().use(rateLimitPlugin, { store: custom })
    expect({ increment: async () => 'x', get: () => undefined, reset: () => {} }).type.not.toBeAssignableTo<RateLimitStore>()
    expect({ increment: async () => 1, reset: () => {} }).type.not.toBeAssignableTo<RateLimitStore>()
    expect(new AsterFlow().use).type.not.toBeCallableWith(rateLimitPlugin, { store: { increment: async () => 'x', get: () => undefined, reset: () => {} } })
  })

  test('the request passed to callbacks is typed, not any', () => {
    expect<RateLimitRequest>().type.toBe<AsterRequest<Runtime>>()
    expect<Parameters<NonNullable<RateLimitOptions['keyGenerator']>>[0]>().type.not.toBe<any>()
  })

  test('.rateLimit() chains on MethodClass and types request.rateLimit / resetRateLimit', () => {
    expect(new Method({ path: '/x' }).rateLimit(false)).type.toBeAssignableTo<MethodClass>()
    new Method({ path: '/a' })
      .rateLimit({ limit: 1, window: 1_000, algorithm: 'sliding-window' })
      .handler(({ request, response }) => {
        expect(request.rateLimit).type.toBe<RateLimitResult | undefined>()
        expect(request.resetRateLimit).type.toBe<(() => Promise<void>) | undefined>()
        return response.success({ ok: true })
      })
    expect(new Method({ path: '/x' }).rateLimit).type.not.toBeCallableWith({ limit: 1 })
    expect(new Method({ path: '/x' }).rateLimit).type.not.toBeCallableWith(true)
    // Like the other links, it disappears after `.handler()`.
    expect(new Method({ path: '/x' }).handler(({ response }) => response.success({}))).type.not.toHaveProperty('rateLimit')
  })

  test('path-less builder: .rateLimit after .type() and internals hidden', () => {
    new Method().type(Method.POST).rateLimit({ limit: 1, window: 1 }).handler(({ response }) => response.success({}))
    const chain = new Method().type(Method.POST).rateLimit({ limit: 1, window: 1 })
    expect(chain).type.toHaveProperty('handler')
    expect(chain).type.not.toHaveProperty('extensions')
    expect(chain).type.not.toHaveProperty('path')
    expect(chain).type.not.toHaveProperty('middlewares')
    expect(chain).type.not.toHaveProperty('getHandler')
    expect(chain).type.not.toHaveProperty('mount')
    expect(new Method().rateLimit(false)).type.not.toHaveProperty('extensions')
  })

  test('core RouteDefinition is assignable to RateLimitRoute.definition', () => {
    expect<RouteDefinition>().type.toBeAssignableTo<RateLimitRoute['definition']>()
  })

  test('public classes', () => {
    expect(new MemoryStore()).type.toBeAssignableTo<RateLimitStore>()
    expect(RateLimiter.reset(request)).type.toBe<Promise<void>>()
    const limiter = new AsterFlow().use(rateLimitPlugin).plugin(rateLimitPlugin)?.rateLimiter
    expect(limiter).type.toBe<RateLimiter | undefined>()
    if (limiter) {
      expect(limiter.consume('k')).type.toBe<Promise<RateLimitResult>>()
      expect(limiter.reset(result)).type.toBe<Promise<void>>()
    }
    expect<RateLimitOptions>().type.toBeAssignableFrom({ limit: 1, window: 1, keyGenerator: async () => 'k' })
  })
})
