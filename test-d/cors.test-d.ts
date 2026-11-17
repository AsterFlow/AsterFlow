import { AsterFlow } from 'asterflow'
import type { AsterResponse } from '@asterflow/response'
import type { PluginLogger } from '@asterflow/plugin'
import { Method, type MethodClass, type RouteExtensions } from '@asterflow/router'
import {
  CorsPolicy,
  corsPlugin,
  type CorsHeaders,
  type CorsLogger,
  type CorsOptions,
  type CorsOrigin,
  type CorsOriginMatcher,
  type CorsRequest,
  type CorsRequestInfo,
  type CorsRouteOptions
} from '@asterflow/cors'
import { describe, expect, test } from 'tstyche'

declare const request: CorsRequest
declare const options: CorsOptions
declare const thenable: PromiseLike<boolean>
declare const response: AsterResponse

describe('cors types', () => {
  test('app.use accepts a partial config and rejects bad values', () => {
    new AsterFlow().use(corsPlugin, { origin: ['https://a.test', /^https:\/\/b\.test$/], credentials: true, maxAge: 600, matcherTimeoutMs: 1000 })
    new AsterFlow().use(corsPlugin)
    expect(new AsterFlow().use).type.not.toBeCallableWith(corsPlugin, { origin: 1 })
    expect(new AsterFlow().use).type.not.toBeCallableWith(corsPlugin, { optionsSuccessStatus: 201 })
    expect(new AsterFlow().use).type.not.toBeCallableWith(corsPlugin, { credentials: 'yes' })
    expect(new AsterFlow().use).type.not.toBeCallableWith(corsPlugin, { matcherTimeoutMs: '5s' })
  })

  test('origin union and matcher', () => {
    expect<CorsOrigin>().type.toBeAssignableFrom(/re/)
    expect<CorsOrigin>().type.toBeAssignableFrom(true as const)
    expect<CorsOrigin>().type.toBeAssignableFrom(['https://a.test', /re/])
    expect<CorsOrigin>().type.toBeAssignableFrom(async (origin: string) => origin.length > 0)
    expect<CorsOrigin>().type.not.toBeAssignableFrom(false as const)
    expect<CorsRouteOptions>().type.toBeAssignableFrom(false as const)
    expect<CorsOriginMatcher>().type.toBeAssignableFrom((origin: string, request: CorsRequest) => Promise.resolve(origin === request.getHeaders().origin))
    expect<CorsOriginMatcher>().type.toBeAssignableFrom((origin: string) => origin === 'https://a.test')
    expect<CorsOriginMatcher>().type.toBeAssignableFrom(() => thenable)
    expect<CorsOriginMatcher>().type.not.toBeAssignableFrom(() => 'yes')
  })

  test('.cors() on MethodClass and the RouteExtensions augmentation', () => {
    expect(new Method({ path: '/x' }).cors(false)).type.toBeAssignableTo<MethodClass>()
    new Method({ path: '/x' }).cors({ maxAge: 10 }).handler(({ response }) => response.success({ ok: true }))
    expect(new Method({ path: '/x' }).cors).type.not.toBeCallableWith({ maxAge: '10' })
    expect(new Method({ path: '/x' }).cors).type.not.toBeCallableWith(true)
    expect(new Method({ path: '/x' }).cors).type.not.toBeCallableWith({ origin: 1 })
    expect<RouteExtensions['cors']>().type.toBe<CorsRouteOptions | undefined>()
    // `.cors()` preserva as Props do método (path, métodos, schema).
    const method = new Method({ path: '/x', methods: ['post'] })
    expect(method.cors({ maxAge: 1 })).type.toBe<typeof method>()
    expect(method.cors(false)).type.toBe<typeof method>()
  })

  test('policy API', () => {
    expect(CorsPolicy.DEFAULTS).type.toBe<CorsOptions>()
    expect(CorsPolicy.for(options)).type.toBe<CorsPolicy>()
    expect(CorsPolicy.for(options, false)).type.toBe<CorsPolicy | null>()
    expect(CorsPolicy.inspect(request)).type.toBe<CorsRequestInfo>()
    expect(new CorsPolicy(options).headers(request)).type.toBe<Promise<CorsHeaders>>()
    expect(new CorsPolicy(options).allowOrigin(request)).type.toBe<Promise<string | null>>()
    expect(new CorsPolicy(options).actualHeaders(request)).type.toBe<Promise<CorsHeaders>>()
    expect(new CorsPolicy(options).preflightHeaders(request)).type.toBe<Promise<CorsHeaders>>()
    const info = CorsPolicy.inspect(request)
    expect(info.request).type.toBe<CorsRequest>()
    expect(new CorsPolicy(options).headers(info)).type.toBe<Promise<CorsHeaders>>()
    expect(new CorsPolicy(options).actualHeaders).type.toBeCallableWith(info, new AsterFlow().logger)
    expect(new CorsPolicy(options).preflightHeaders).type.toBeCallableWith(info)
    // `info` não é mais um terceiro parâmetro: Origin e request vêm sempre do mesmo objeto.
    expect(new CorsPolicy(options).headers).type.not.toBeCallableWith(request, undefined, info)
    expect(new CorsPolicy(options).actualHeaders).type.not.toBeCallableWith(request, undefined, info)
    expect(new CorsPolicy(options).preflightHeaders).type.not.toBeCallableWith(request, undefined, info)
    expect(new CorsPolicy(options).warnings).type.toBe<readonly string[]>()
    expect(CorsPolicy.applyTo).type.toBeCallableWith(response, {} as CorsHeaders)
    expect(CorsPolicy.applyTo(response, {})).type.toBe<void>()
    expect(CorsPolicy.inspect(request).preflight).type.toBe<boolean>()
    // `origin` não é mais parâmetro público: vem sempre do próprio request.
    expect(new CorsPolicy(options).allowOrigin).type.not.toBeCallableWith(request, undefined, 'https://other.test')
  })

  test('CorsLogger accepts the framework loggers', () => {
    expect<CorsLogger>().type.toBeAssignableFrom(new AsterFlow().logger)
    expect<CorsLogger>().type.toBeAssignableFrom<PluginLogger>()
    expect<CorsLogger>().type.toBeAssignableFrom({ error: (message: string) => void message })
    expect(new CorsPolicy(options).allowOrigin).type.toBeCallableWith(request, {} as PluginLogger)
    expect(new CorsPolicy(options).allowOrigin).type.not.toBeCallableWith(request, { warn: () => {} })
  })

  test('policy and headers are readonly', () => {
    const policy = new CorsPolicy(options)
    // @ts-expect-error credentials é readonly
    policy.credentials = true
    // @ts-expect-error warnings é readonly
    policy.warnings = []
    const headers: CorsHeaders = { Vary: 'Origin' }
    // @ts-expect-error CorsHeaders é um record readonly
    headers.Vary = 'x'
  })
})
