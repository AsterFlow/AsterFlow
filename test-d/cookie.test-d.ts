import { kfg } from '@asterflow/kfg'
import { c } from 'kfg'
import { AsterFlow } from 'asterflow'
import { Adapter, Runtime } from '@asterflow/adapter'
import { Method, type PluginContexts } from '@asterflow/router'
import { AsterResponse } from '@asterflow/response'
import {
  CookieError,
  CookieParser,
  CookieSerializer,
  CookieSigner,
  CookieState,
  cookiePlugin,
  type CookieConfig,
  type CookieErrorCode,
  type CookieOptions,
  type CookiePriority,
  type CookieSameSite,
  type CookieSignOptions,
  type InferCookieRequestFragment,
  type CookieScope,
  type ResolvedCookieState,
  type UnsignResult
} from '@asterflow/cookie'
import { CookieRequest } from '../plugins/cookie/src/controllers/CookieRequest'
import { CookieResponse } from '../plugins/cookie/src/controllers/CookieResponse'
import { DEFAULT_COOKIE_CONFIG } from '../plugins/cookie/src/controllers/cookieDefaults'
import { z } from 'zod'
import { sessionPlugin } from '@asterflow/session'
import { csrfPlugin } from '@asterflow/csrf'
import { describe, expect, test } from 'tstyche'

describe('cookie classes', () => {
  test('parser, serializer and signer signatures', () => {
    expect(CookieParser.parse('a=1')).type.toBe<Readonly<Record<string, string>>>()
    expect(CookieParser.parse(undefined)).type.toBe<Readonly<Record<string, string>>>()
    expect(CookieSerializer.serialize('a', 'b', { sameSite: 'lax', maxAge: 1 })).type.toBe<string>()
    expect(CookieSerializer.serialize).type.not.toBeCallableWith('a', 'b', { sameSite: 'foo' })
    expect(CookieSerializer.serialize).type.not.toBeCallableWith('a', 1)

    const signer = new CookieSigner(['a', 'b'])
    expect(signer.unsign('a', 'b')).type.toBe<UnsignResult | undefined>()
    expect(signer.verify('a', 'b')).type.toBe<string | undefined>()
    expect(signer.size).type.toBe<number>()
    expect(signer).type.not.toHaveProperty('secrets')
    expect(signer.toJSON()).type.toBe<{ secrets: number }>()
    expect(new CookieSigner('s').sign('a', 'b', { expiresAt: new Date() })).type.toBe<string>()
    expect(new CookieSigner('s').sign).type.not.toBeCallableWith('a', 'b', { expiresAt: 1 })
    expect(CookieSigner).type.not.toBeConstructableWith(1)
    expect(new CookieSigner('s').sign('a', 'b')).type.toBe<string>()
    expect(new CookieSigner('s').sign('a', 'b', { maxAge: 60 })).type.toBe<string>()
    expect(new CookieSigner('s').hasWeakSecret).type.toBe<boolean>()
    expect(CookieParser.parse(['a=1'])).type.toBe<Readonly<Record<string, string>>>()
    expect(CookieSerializer.mergeOptions({ path: '/' }, undefined)).type.toBe<CookieOptions>()
    expect(CookieSerializer.lifetime({ maxAge: 1 })).type.toBe<number | undefined>()
  })

  test('mixin method signatures used by other plugins', () => {
    expect<CookieRequest['getSignedCookie']>().type.toBe<(name: string) => string | undefined>()
    expect<CookieRequest['getCookie']>().type.toBe<(name: string) => string | undefined>()
    expect<CookieRequest['unsignCookie']>().type.toBe<(name: string) => UnsignResult | undefined>()
    expect<CookieRequest['isCookieRotated']>().type.toBe<(name: string) => boolean>()
    expect<ReturnType<CookieResponse['getSetCookies']>>().type.toBe<string[]>()
    expect<Parameters<CookieResponse['setCookieLine']>>().type.toBe<[name: string, line: string, scope?: CookieScope]>()
  })

  test('errors, config and state', () => {
    expect(new CookieError('x', 'TOO_LARGE').code).type.toBe<CookieErrorCode>()
    expect(CookieError).type.not.toBeConstructableWith('x', 'NOPE')
    expect(DEFAULT_COOKIE_CONFIG).type.toBe<CookieConfig>()
    expect(CookieState.of({})).type.toBe<ResolvedCookieState | undefined>()
    const host = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
    expect(CookieState.for(host)).type.toBe<ResolvedCookieState | undefined>()
    expect(CookieState.for).type.not.toBeCallableWith({})
    expect(CookieState.signer({})).type.toBe<CookieSigner>()
    expect(CookieState.requireSigner(undefined)).type.toBe<CookieSigner>()
    expect<UnsignResult>().type.toBe<{ readonly value: string, readonly rotated: boolean, readonly expiresAt?: Date }>()
    expect({ sameSite: true, priority: 'high' as const }).type.toBeAssignableTo<CookieOptions>()
  })
})

describe('plugin config', () => {
  test('accepts secrets and defaults, rejects wrong types', () => {
    const app = new AsterFlow()
    expect(app.use).type.toBeCallableWith(cookiePlugin, { secrets: ['a', 'b'] })
    expect(app.use).type.toBeCallableWith(cookiePlugin, { secrets: 'a', defaults: { secure: true } })
    expect(app.use).type.not.toBeCallableWith(cookiePlugin, { secrets: 1 })
    expect(app.use).type.toBeCallableWith(cookiePlugin, { secrets: ['a', 'b'] as const })
    expect<CookieConfig['secrets']>().type.toBe<string | readonly string[] | undefined>()
  })
})

describe('route extension', () => {
  test('.cookies(schema) types request.cookies', () => {
    const route = new Method()
      .cookies(z.object({ a: z.string(), n: z.number().optional() }), { signed: ['a'] })
    expect(route).type.toHaveProperty('handler')
    expect(route).type.not.toHaveProperty('extensions')
    expect(route).type.not.toHaveProperty('methods')
    expect(route).type.not.toHaveProperty('middlewares')
    expect(route).type.not.toHaveProperty('path')
    expect(route).type.not.toHaveProperty('getHandler')
    expect(route).type.not.toHaveProperty('getSchema')
    route.handler(({ request, response }) => {
      expect(request.cookies).type.toBe<{ a: string; n?: number | undefined }>()
      return response.success({ ok: true })
    })
  })

  test('signed only accepts schema keys', () => {
    const route = new Method({ path: '/me' })
    expect(route.cookies).type.not.toBeCallableWith(z.object({ a: z.string() }), { signed: ['zzz'] })
    expect(route.cookies).type.toBeCallableWith(z.object({ a: z.string() }))
    expect(route.cookies).type.toBeCallableWith(z.object({ a: z.string() }), { signed: ['a'] as const })
  })

  test('.cookies(kfgSchema) types request.cookies', () => {
    new Method({ path: '/kfg' })
      .cookies(kfg(c.object({ a: c.string() })))
      .handler(({ request, response }) => {
        expect(request.cookies.a).type.toBe<string>()
        return response.success({ ok: true })
      })
  })

  test('the cookie helpers are always present once the package is imported', () => {
    new Method({ path: '/x' }).handler(({ request, response }) => {
      expect(request.cookies).type.toBe<Readonly<Record<string, string>>>()
      expect(request.getSignedCookie).type.toBe<(name: string) => string | undefined>()
      expect(request.getCookie).type.toBe<(name: string) => string | undefined>()
      expect(request.unsignCookie).type.toBe<(name: string) => UnsignResult | undefined>()
      expect(request.isCookieRotated).type.toBe<(name: string) => boolean>()
      return response.success({ ok: true })
    })
  })

  test('option types', () => {
    expect<CookieSignOptions>().type.toBe<{ maxAge?: number, expiresAt?: Date }>()
    expect<'Lax'>().type.toBeAssignableTo<CookieSameSite>()
    expect<'none'>().type.toBeAssignableTo<CookieSameSite>()
    expect<true>().type.toBeAssignableTo<CookieSameSite>()
    expect<'nope'>().type.not.toBeAssignableTo<CookieSameSite>()
    expect<'High'>().type.toBeAssignableTo<CookiePriority>()
    expect<'urgent'>().type.not.toBeAssignableTo<CookiePriority>()
  })

  test('InferCookieRequestFragment', () => {
    expect<InferCookieRequestFragment<z.ZodObject<{ a: z.ZodString }>>>().type.toBe<{ cookies: { a: string } }>()
  })
})

describe('response helpers', () => {
  test('are always present once @asterflow/cookie is imported and return the same response type', () => {
    const response = new AsterResponse()
    expect(response.cookie('a', 'b', { secure: true })).type.toBe<AsterResponse>()
    expect(response.clearCookie).type.not.toBeCallableWith('a', { maxAge: 1 })
    expect(response.signedCookie('a', 'b')).type.toBe<AsterResponse>()
    expect(response.clearCookie('a', { path: '/' })).type.toBe<AsterResponse>()
    expect(response.getSetCookies()).type.toBe<string[]>()
    expect(response.resignCookie('a', { value: 'v', rotated: true })).type.toBe<AsterResponse>()
    expect(response.resignCookie).type.not.toBeCallableWith('a', { value: 'v', rotated: true }, { maxAge: 1 })
    expect<CookieResponse['resignCookie']>().type.toBe<(name: string, result: UnsignResult, options?: Omit<CookieOptions, 'maxAge' | 'expires'>) => CookieResponse>()
  })
})

describe('cookie + session + csrf (flatten: false)', () => {
  test('config keys stay out of the handler plugins type, but app.plugin(x) is typed', () => {
    expect<PluginContexts>().type.not.toHaveProperty('secrets')
    expect<PluginContexts>().type.not.toHaveProperty('cookie')
    const app = new AsterFlow().use(cookiePlugin, { secrets: 's' }).use(sessionPlugin, { secrets: 's' }).use(csrfPlugin, { secrets: 's' })
    expect(app.plugin(cookiePlugin)!).type.toHaveProperty('secrets')
    expect(app.plugin(sessionPlugin)!).type.toHaveProperty('cookie')
    expect(app.plugin(csrfPlugin)!).type.toHaveProperty('cookie')
    expect(app.plugin(csrfPlugin)!).type.toHaveProperty('secrets')
  })
})
