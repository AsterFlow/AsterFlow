import { AsterFlow } from 'asterflow'
import { Method, type MethodClass, type RouteExtensions } from '@asterflow/router'
import type { AsterResponse } from '@asterflow/response'
import {
  ContentSecurityPolicy,
  HelmetHeaders,
  HelmetPolicy,
  helmetPlugin,
  type CspDirectiveName,
  type CspDirectives,
  type CspKebabDirectiveName,
  type HelmetHeaderTuple,
  type HelmetOptions,
  type HelmetRouteOptions,
  type PermissionsPolicyOptions,
  type ReferrerPolicyToken
} from '@asterflow/helmet'
import { describe, expect, test } from 'tstyche'

describe('helmet types', () => {
  test('app.use accepts a partial config and rejects bad values', () => {
    new AsterFlow().use(helmetPlugin)
    new AsterFlow().use(helmetPlugin, {
      contentSecurityPolicy: { directives: { scriptSrc: ['\'self\'', ContentSecurityPolicy.NONCE], 'img-src': null }, reportOnly: false },
      strictTransportSecurity: { maxAge: 63072000, preload: true },
      xFrameOptions: { action: 'deny' },
      referrerPolicy: { policy: ['no-referrer', 'strict-origin-when-cross-origin'] },
      crossOriginEmbedderPolicy: true,
      permissionsPolicy: { camera: [], geolocation: ['self', 'https://a.test'], fullscreen: '*' },
      xPoweredBy: true
    })
    expect(new AsterFlow().use).type.not.toBeCallableWith(helmetPlugin, { xFrameOptions: { action: 'allow-from' } })
    expect(new AsterFlow().use).type.not.toBeCallableWith(helmetPlugin, { referrerPolicy: { policy: 'nope' } })
    expect(new AsterFlow().use).type.not.toBeCallableWith(helmetPlugin, { strictTransportSecurity: { maxAge: '1y' } })
    expect(new AsterFlow().use).type.not.toBeCallableWith(helmetPlugin, { permissionsPolicy: true })
  })

  test('.helmet() on MethodClass and the RouteExtensions augmentation', () => {
    expect(new Method({ path: '/x' }).helmet(false)).type.toBeAssignableTo<MethodClass>()
    expect(new Method({ path: '/x' }).helmet({ xFrameOptions: false })).type.toBeAssignableTo<MethodClass>()
    expect(new Method({ path: '/x' }).helmet).type.not.toBeCallableWith(true)
    expect(new Method({ path: '/x' }).helmet).type.not.toBeCallableWith({ hsts: {} })
    expect<RouteExtensions['helmet']>().type.toBe<HelmetRouteOptions | undefined>()
    // Os Props da rota (path, methods, schema) sobrevivem ao `.helmet()`.
    const method = new Method({ path: '/x', methods: ['post'] })
    expect(method.helmet(false)).type.toBe<typeof method>()
    expect(method.helmet({ contentSecurityPolicy: { directives: { scriptSrc: [ContentSecurityPolicy.NONCE] } } })).type.toBe<typeof method>()
    expect<HelmetRouteOptions>().type.toBeAssignableFrom({ contentSecurityPolicy: { directives: { frameAncestors: ['\'none\''] }, reportOnly: true } })
  })

  test('response.cspNonce', () => {
    expect<AsterResponse['cspNonce']>().type.toBe<string | undefined>()
    new Method({ path: '/x' }).handler(({ response }) => {
      expect(response.cspNonce).type.toBe<string | undefined>()
      return response.success({ ok: true })
    })
  })

  test('public classes', () => {
    expect(ContentSecurityPolicy.getDefaultDirectives()).type.toBe<Record<string, string[]>>()
    expect(new ContentSecurityPolicy().value('n')).type.toBe<string>()
    expect(new ContentSecurityPolicy().headerName).type.toBe<'Content-Security-Policy' | 'Content-Security-Policy-Report-Only'>()
    expect(HelmetPolicy.for({})).type.toBe<HelmetPolicy>()
    expect(HelmetPolicy.for({}, { xFrameOptions: false })).type.toBe<HelmetPolicy>()
    expect(HelmetPolicy.for({}, false)).type.toBe<HelmetPolicy | null>()
    expect(HelmetPolicy.for({}, {} as HelmetRouteOptions | undefined)).type.toBe<HelmetPolicy | null>()
    expect(HelmetHeaders.strictTransportSecurity({ maxAge: 1 })).type.toBe<HelmetHeaderTuple | null>()
    expect(HelmetHeaders.DEFAULTS['X-Frame-Options']).type.toBe<'SAMEORIGIN'>()
    expect(HelmetHeaders.DEFAULTS['Content-Security-Policy']).type.toBe<string>()
    expect(HelmetHeaders.DEFAULTS).type.not.toHaveProperty('X-Frame-Option')
    expect<keyof typeof HelmetHeaders.DEFAULTS>().type.toBe<
      | 'Content-Security-Policy' | 'Cross-Origin-Opener-Policy' | 'Cross-Origin-Resource-Policy' | 'Origin-Agent-Cluster'
      | 'Referrer-Policy' | 'Strict-Transport-Security' | 'X-Content-Type-Options' | 'X-DNS-Prefetch-Control'
      | 'X-Download-Options' | 'X-Frame-Options' | 'X-Permitted-Cross-Domain-Policies' | 'X-XSS-Protection'
    >()
    // Diretivas conhecidas (camelCase e kebab-case) têm autocomplete; desconhecidas continuam aceitas.
    expect<keyof CspDirectives>().type.toBe<string>()
    expect<CspDirectiveName>().type.toBeAssignableFrom('frameAncestors' as const)
    expect<CspKebabDirectiveName>().type.toBeAssignableFrom('script-src-elem' as const)
    expect<CspKebabDirectiveName>().type.not.toBeAssignableFrom('scriptSrc' as const)
    expect<CspDirectives>().type.toBeAssignableFrom({ 'future-directive': ['\'self\''] })
    expect<CspDirectives>().type.not.toBeAssignableFrom({ reportTo: 1 })
    expect<CspDirectives>().type.toBeAssignableFrom({ defaultSrc: ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC })
    expect<CspDirectives>().type.toBeAssignableFrom({ scriptSrc: new Set(['\'self\'', ContentSecurityPolicy.NONCE]) })
    expect<CspDirectives>().type.not.toBeAssignableFrom({ scriptSrc: [1] })
    expect<CspDirectives>().type.not.toBeAssignableFrom({ scriptSrc: [Symbol('x')] })
    // Guardado numa variável, o marcador continua aceito (não alarga para `symbol`).
    const sources = ['\'self\'', ContentSecurityPolicy.NONCE]
    expect<CspDirectives>().type.toBeAssignableFrom({ scriptSrc: sources })
    expect<ReferrerPolicyToken>().type.not.toBeAssignableFrom('nope' as const)
    expect<PermissionsPolicyOptions>().type.not.toBeAssignableFrom({ camera: ['ftp://a.test'] as const })
    // `src` só vale no atributo `allow` do iframe, não no cabeçalho.
    expect<PermissionsPolicyOptions>().type.not.toBeAssignableFrom({ camera: ['src'] as const })
    expect<HelmetOptions>().type.not.toBeAssignableFrom({ crossOriginEmbedderPolicy: { policy: 'same-origin' } as const })
  })
})
