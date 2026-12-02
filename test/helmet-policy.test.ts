import { describe, expect, test } from 'bun:test'
import { HelmetValidation } from '../plugins/helmet/src/controllers/HelmetValidation'
import { ContentSecurityPolicy, HelmetHeaders, HelmetPolicy, type CspDirectives, type HelmetOptions } from '../plugins/helmet/src/index'

const csp = (directives: CspDirectives, extra: object = {}) => new ContentSecurityPolicy({ directives, ...extra })
const NONCE = ContentSecurityPolicy.NONCE
/** Digests of the right size (32 and 48 bytes in base64). */
const SHA256 = `'sha256-${'a'.repeat(43)}='`
const SHA384 = `'sha384-${'x/y+'.repeat(16)}'`

// Parity with helmet v8 (the only hand-written copy of the defaults) is checked in test/helmet.test.ts.

describe('ContentSecurityPolicy: building', () => {
  test('defaults, header name and no nonce', () => {
    const policy = new ContentSecurityPolicy()
    expect(policy.value()).toBe(HelmetHeaders.DEFAULTS['Content-Security-Policy'])
    expect(policy.headerName).toBe('Content-Security-Policy')
    expect(policy.reportOnly).toBe(false)
    expect(policy.usesNonce).toBe(false)
    expect(policy.value('abc')).toBe(policy.value())
    expect(policy.warnings).toEqual([])
  })

  test('camelCase and kebab-case keys, null removes, empty list emits the bare name', () => {
    const policy = csp({ scriptSrc: ['\'self\'', 'https://cdn.test'], 'style-src': null, sandbox: [] })
    expect(policy.directives.get('script-src')).toEqual(['\'self\'', 'https://cdn.test'])
    expect(policy.directives.has('style-src')).toBe(false)
    expect(policy.value()).toEndWith(';upgrade-insecure-requests;sandbox')
  })

  test('a string value is used as is; iterables are accepted', () => {
    expect(csp({ defaultSrc: '\'self\' https:' }, { useDefaults: false }).value()).toBe('default-src \'self\' https:')
    expect(csp({ defaultSrc: new Set(['\'none\'']) }, { useDefaults: false }).value()).toBe('default-src \'none\'')
  })

  test('DANGEROUSLY_DISABLE_DEFAULT_SRC removes default-src', () => {
    const policy = csp({ defaultSrc: ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC })
    expect(policy.value()).toStartWith('base-uri \'self\';')
    // An override on top inherits the opt-out; an explicit default-src undoes it.
    expect(new ContentSecurityPolicy({ directives: { imgSrc: ['\'none\''] } }, policy).directives.has('default-src')).toBe(false)
    expect(new ContentSecurityPolicy({ directives: { defaultSrc: ['\'self\''] } }, policy).value()).toContain('default-src \'self\'')
  })

  test('getDefaultDirectives returns a fresh copy', () => {
    const copy = ContentSecurityPolicy.getDefaultDirectives()
    copy['default-src']!.push('https:')
    delete copy['object-src']
    expect(ContentSecurityPolicy.getDefaultDirectives()['default-src']).toEqual(['\'self\''])
    expect(new ContentSecurityPolicy().value()).toBe(HelmetHeaders.DEFAULTS['Content-Security-Policy'])
  })

  test('nonce template', () => {
    const policy = csp({ scriptSrc: [NONCE], styleSrc: ['\'self\'', NONCE] })
    expect(policy.usesNonce).toBe(true)
    expect(policy.value()).toContain(';script-src;')
    expect(policy.value('abc+/=')).toContain(';script-src \'nonce-abc+/=\';')
    expect(policy.value('abc')).toContain(';style-src \'self\' \'nonce-abc\'')
    expect(() => policy.value('a\'b')).toThrow('base64')
  })

  test('without a nonce, \'unsafe-inline\' is dropped from directives that list NONCE', () => {
    const policy = csp({ scriptSrc: ['\'self\'', '\'unsafe-inline\'', NONCE], styleSrc: ['\'self\'', '\'UNSAFE-INLINE\'', SHA256, NONCE] })
    expect(policy.value()).toContain(';script-src \'self\';')
    expect(policy.value()).toContain(`;style-src 'self' ${SHA256}`)
    expect(policy.value()).not.toContain('unsafe-inline')
    // With a nonce it stays (CSP1 fallback; CSP2+ browsers ignore it).
    expect(policy.value('abc')).toContain(';script-src \'self\' \'unsafe-inline\' \'nonce-abc\';')
    // A directive without NONCE does not change (the default style-src keeps 'unsafe-inline').
    expect(csp({ scriptSrc: [NONCE] }).value()).toContain(';style-src \'self\' https: \'unsafe-inline\'')
  })

  test('NONCE is accepted in default-src and the -elem/-attr variants', () => {
    const policy = csp({ defaultSrc: ['\'self\'', NONCE], scriptSrcElem: [NONCE], styleSrcAttr: [NONCE], 'style-src-elem': [NONCE], scriptSrcAttr: [NONCE] })
    const value = policy.value('abc')
    expect(value).toStartWith('default-src \'self\' \'nonce-abc\';')
    for (const name of ['script-src-elem', 'style-src-attr', 'style-src-elem', 'script-src-attr']) {
      expect(value).toContain(`;${name} 'nonce-abc'`)
    }
  })

  test('a base policy is merged per directive; useDefaults false ignores it; reportOnly is inherited', () => {
    const base = csp({ scriptSrc: ['https://a.test'] }, { reportOnly: true })
    const merged = new ContentSecurityPolicy({ directives: { 'frame-ancestors': ['\'none\''] } }, base)
    expect(merged.directives.get('script-src')).toEqual(['https://a.test'])
    expect(merged.directives.get('frame-ancestors')).toEqual(['\'none\''])
    expect(merged.headerName).toBe('Content-Security-Policy-Report-Only')
    const strict = new ContentSecurityPolicy({ useDefaults: false, directives: { defaultSrc: ['\'none\''] } }, base)
    expect(strict.value()).toBe('default-src \'none\'')
    // useDefaults: false ignores the whole base, reportOnly included: the route policy is enforced.
    expect(strict.headerName).toBe('Content-Security-Policy')
    expect(new ContentSecurityPolicy({ useDefaults: false, reportOnly: true, directives: { defaultSrc: ['\'none\''] } }, base).headerName).toBe('Content-Security-Policy-Report-Only')
    // A route can turn off an inherited report-only.
    expect(new ContentSecurityPolicy({ reportOnly: false }, base).headerName).toBe('Content-Security-Policy')
  })
})

describe('ContentSecurityPolicy: validation', () => {
  const cases: Array<[string, CspDirectives, string]> = [
    ['invalid name', { 'Script-Src': [] }, 'not a valid'],
    ['trailing dash', { 'script-': [] }, 'not a valid'],
    ['duplicate after normalization', { scriptSrc: [], 'script-src': [] }, 'more than one "script-src"'],
    ['semicolon', { scriptSrc: ['a;b'] }, '";" and ","'],
    ['comma', { scriptSrc: ['a,b'] }, '";" and ","'],
    ['CR/LF', { scriptSrc: ['a\r\nX-Evil: 1'] }, 'control character'],
    ['default-src null', { defaultSrc: null }, 'set to `null`'],
    ['sentinel elsewhere', { scriptSrc: ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC }, 'only valid for default-src'],
    ['NONCE outside script/style', { imgSrc: [NONCE] }, 'NONCE is only valid'],
    ['non-iterable value', { scriptSrc: 1 as unknown as string }, 'must be a list'],
    ['non-string source', { scriptSrc: [1 as unknown as string] }, 'non-string source'],
    ['mixed case after a hyphen', { 'script-Src': [] }, 'not a valid'],
    ['nonce- prefix unquoted', { scriptSrc: ['nonce-abc'] }, 'should be quoted'],
    ['empty quoted nonce', { scriptSrc: ['\'nonce-\''] }, 'not a known keyword, nonce or hash'],
    ['invalid quoted nonce', { scriptSrc: ['\'nonce-a!b\''] }, 'not a known keyword, nonce or hash'],
    ['empty quoted hash', { scriptSrc: ['\'sha256-\''] }, 'not a known keyword, nonce or hash'],
    ['invalid quoted hash', { scriptSrc: ['\'sha256-!!!\''] }, 'not a known keyword, nonce or hash'],
    ['typo in a quoted keyword', { scriptSrc: ['\'slef\''] }, 'not a known keyword, nonce or hash'],
    ['unknown keyword in require-trusted-types-for', { requireTrustedTypesFor: ['\'style\''] }, 'not a known keyword'],
    ['bare keyword in require-trusted-types-for', { requireTrustedTypesFor: ['script'] }, 'should be quoted'],
    ['source keyword in trusted-types', { trustedTypes: ['\'self\''] }, 'not a known keyword'],
    ['malformed quoted token in an unknown directive', { fooBar: ['\'a b\'', '\'x!\''] }, 'not a known keyword'],
    ['sha256- prefix unquoted', { scriptSrc: ['sha256-abc'] }, 'should be quoted'],
    ['truncated SHA-256 hash', { scriptSrc: ['\'sha256-abc\''] }, 'must be a base64 SHA-256 digest (44 chars)'],
    ['SHA-384 hash with a SHA-256 length', { scriptSrc: [`'sha384-${'a'.repeat(43)}='`] }, 'must be a base64 SHA-384 digest (64 chars)'],
    ['truncated SHA-512 hash', { styleSrc: [`'sha512-${'a'.repeat(85)}'`] }, 'must be a base64 SHA-512 digest (88 chars)'],
    ['unsafe-inline in frame-ancestors', { frameAncestors: ['\'unsafe-inline\''] }, 'not a known keyword'],
    ['hash in frame-ancestors', { frameAncestors: [SHA256] }, 'not a known keyword'],
    ['bare keyword in frame-ancestors', { frameAncestors: ['self'] }, 'should be quoted'],
    ['quoted sandbox flag', { sandbox: ['\'allow-scripts\''] }, 'takes no quoted tokens'],
    ['quoted keyword in sandbox', { sandbox: ['\'self\''] }, 'takes no quoted tokens'],
    ['non allow-* sandbox value', { sandbox: ['scripts'] }, 'not a sandbox flag'],
    ['quoted report-to group', { reportTo: ['\'csp\''] }, 'takes no quoted tokens'],
    ['quoted report-uri', { reportUri: ['\'self\''] }, 'takes no quoted tokens'],
    ['bare keyword in webrtc', { webrtc: ['block'] }, 'should be quoted'],
    ['non-ASCII (euro sign)', { imgSrc: ['https://cdn.exemple.com/\u20ac'] }, 'not visible ASCII'],
    ['non-ASCII (latin-1)', { imgSrc: ['https://b\u00e4r.test'] }, 'not visible ASCII'],
    ['non-breaking space', { imgSrc: ['\'self\'\u00a0https:'] }, 'not visible ASCII'],
    ['empty source', { scriptSrc: [''] }, 'empty source'],
    ['whitespace-only source', { scriptSrc: ['\'self\'', '  '] }, 'empty source'],
    ['empty string value', { scriptSrc: '' }, 'empty source'],
    ['string value with a separator', { defaultSrc: '\'self\'; script-src *' }, '";" and ","'],
    ['string value with CR/LF', { defaultSrc: '\'self\'\r\nX: 1' }, 'control character'],
    ['string value with a tab', { defaultSrc: '\'self\'\thttps:' }, 'control character'],
    ['bare keyword inside a string value', { defaultSrc: 'self https:' }, 'should be quoted'],
    ['non-ASCII inside a string value', { defaultSrc: '\'self\' https://\u20ac.test' }, 'not visible ASCII'],
    ['missing closing quote', { scriptSrc: ['\'self'] }, 'not a known keyword, nonce or hash'],
    ['missing opening quote', { scriptSrc: ['self\''] }, 'not a known keyword, nonce or hash'],
    ['unknown quoted keyword', { scriptSrc: ['\'unknown\''] }, 'not a known keyword, nonce or hash'],
    ['double quotes', { scriptSrc: ['"x"'] }, 'not a known keyword, nonce or hash'],
    ['quote inside a quoted token', { scriptSrc: ['\'se\'lf\''] }, 'not a known keyword, nonce or hash'],
    ['empty quotes', { scriptSrc: ['\'\''] }, 'not a known keyword, nonce or hash'],
    ['upgrade-insecure-requests with a value', { upgradeInsecureRequests: ['x'] }, 'takes no value'],
    ['block-all-mixed-content with a value', { 'block-all-mixed-content': '\'self\'' }, 'takes no value']
  ]
  for (const [name, directives, message] of cases) {
    test(name, () => expect(() => csp(directives)).toThrow(message))
  }

  test('a source with several space-separated tokens is split and each token validated', () => {
    const policy = csp({ defaultSrc: '  \'self\'   https:  ', imgSrc: ['\'self\' data:', 'https://a.test'] })
    expect(policy.directives.get('default-src')).toEqual(['\'self\'', 'https:'])
    expect(policy.directives.get('img-src')).toEqual(['\'self\'', 'data:', 'https://a.test'])
    expect(policy.value()).toStartWith('default-src \'self\' https:;')
    expect(policy.value()).toContain(';img-src \'self\' data: https://a.test;')
  })

  test('quoted keywords, nonces and hashes are accepted; a quote inside a URL is not a quoted token', () => {
    const policy = csp({ scriptSrc: ['\'SELF\'', '\'nonce-abc\'', SHA384, 'https://a.test/it\'s'], upgradeInsecureRequests: [], blockAllMixedContent: [] })
    expect(policy.directives.get('script-src')).toEqual(['\'SELF\'', '\'nonce-abc\'', SHA384, 'https://a.test/it\'s'])
    expect(policy.value()).toEndWith(';upgrade-insecure-requests;block-all-mixed-content')
  })

  test('per-directive quoted keywords: Trusted Types, WebRTC and unknown directives', () => {
    const policy = csp({
      requireTrustedTypesFor: ['\'script\''],
      trustedTypes: ['default', '\'allow-duplicates\''],
      webrtc: ['\'block\''],
      fooBar: ['\'future-keyword\'']
    })
    const value = policy.value()
    expect(value).toContain(';require-trusted-types-for \'script\'')
    expect(value).toContain(';trusted-types default \'allow-duplicates\'')
    expect(value).toContain(';webrtc \'block\'')
    expect(value).toContain(';foo-bar \'future-keyword\'')
    expect(csp({ trustedTypes: ['\'none\''], webrtc: '\'allow\'' }).value()).toContain(';trusted-types \'none\';webrtc \'allow\'')
  })

  test('hashes of the right length are accepted, padded or not, base64 or base64url', () => {
    const hashes = [SHA256, `'sha256-${'a'.repeat(43)}'`, `'SHA512-${'-_'.repeat(43)}=='`, `'sha512-${'z'.repeat(86)}'`]
    expect(csp({ scriptSrc: hashes }).directives.get('script-src')).toEqual(hashes)
  })

  test('bare tokens outside source lists are not keywords: report-to groups and Trusted Types policy names', () => {
    expect(csp({ reportTo: 'none' }).value()).toEndWith(';report-to none')
    expect(csp({ reportTo: ['self'] }).value()).toEndWith(';report-to self')
    expect(csp({ trustedTypes: ['none', 'self'] }).value()).toEndWith(';trusted-types none self')
    expect(() => csp({ scriptSrc: ['self'] })).toThrow('should be quoted')
  })

  test('frame-ancestors takes \'self\', \'none\', schemes and hosts', () => {
    expect(csp({ frameAncestors: ['\'SELF\'', 'https:', 'https://partner.test'] }).value()).toContain(';frame-ancestors \'SELF\' https: https://partner.test;')
    expect(csp({ frameAncestors: ['\'none\''] }).value()).toContain(';frame-ancestors \'none\';')
  })

  test('sandbox takes HTML sandbox flags; an unknown allow-* flag is a warning', () => {
    const known = csp({ sandbox: ['allow-scripts', 'ALLOW-FORMS', 'allow-top-navigation-to-custom-protocols'] })
    expect(known.value()).toEndWith(';sandbox allow-scripts ALLOW-FORMS allow-top-navigation-to-custom-protocols')
    expect(known.warnings).toEqual([])
    const future = csp({ sandbox: ['allow-scripts', 'allow-everything'] })
    expect(future.value()).toEndWith(';sandbox allow-scripts allow-everything')
    expect(future.warnings).toEqual(['sandbox flag "allow-everything" is not known and may be ignored by browsers'])
  })

  test('directive names that are Object.prototype keys are plain unknown directives', () => {
    expect(csp({ constructor: ['x'] }).value()).toEndWith(';constructor x')
    expect(csp({ constructor: ['\'self\''], toString: ['y'] }).value()).toEndWith(';constructor \'self\';to-string y')
  })

  test('host-sources that start with nonce-/sha256- and URLs ending in a quote are accepted', () => {
    const policy = csp({ scriptSrc: ['nonce-cdn.example.com', 'sha256-cdn.example.com', 'https://a.test/it\'', 'https://a.test/x'] })
    expect(policy.directives.get('script-src')).toEqual(['nonce-cdn.example.com', 'sha256-cdn.example.com', 'https://a.test/it\'', 'https://a.test/x'])
  })

  test('duplicate sources are sent once (keywords case-insensitively)', () => {
    const policy = csp({ scriptSrc: ['\'self\'', '\'SELF\' https://a.test', 'https://a.test', NONCE, NONCE] })
    expect(policy.directives.get('script-src')).toEqual(['\'self\'', 'https://a.test', NONCE])
  })

  test('every bare keyword must be quoted', () => {
    for (const keyword of ['self', 'none', 'unsafe-inline', 'unsafe-eval', 'unsafe-hashes', 'wasm-unsafe-eval', 'strict-dynamic', 'report-sample', 'inline-speculation-rules', 'SELF']) {
      expect(() => csp({ scriptSrc: [keyword] })).toThrow('should be quoted')
    }
  })

  test('missing default-src and empty policy', () => {
    expect(() => csp({ scriptSrc: ['\'self\''] }, { useDefaults: false })).toThrow('needs a default-src')
    expect(() => csp({}, { useDefaults: false })).toThrow('no directives')
    expect(() => csp({ defaultSrc: ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC }, { useDefaults: false })).toThrow('no directives')
  })

  test('option shape', () => {
    expect(() => new ContentSecurityPolicy({ directivs: {} } as never)).toThrow('unknown option "directivs" in contentSecurityPolicy')
    expect(() => new ContentSecurityPolicy({ reportOnly: 'yes' } as never)).toThrow('reportOnly must be a boolean')
    expect(() => new ContentSecurityPolicy({ directives: [] as never })).toThrow('directives must be an object')
    expect(() => new ContentSecurityPolicy(null as never)).toThrow('contentSecurityPolicy must be an object')
  })

  test('warnings', () => {
    expect(csp({}, { reportOnly: true }).warnings).toEqual([
      'Content-Security-Policy-Report-Only has no report-uri or report-to directive, so violations are reported nowhere',
      'upgrade-insecure-requests is ignored in Content-Security-Policy-Report-Only'
    ])
    expect(csp({ reportTo: ['csp'], upgradeInsecureRequests: null }, { reportOnly: true }).warnings).toEqual([])
    expect(csp({ scriptSrc: ['\'unsafe-inline\'', SHA256] }).warnings).toEqual(['\'unsafe-inline\' in script-src is ignored by browsers when a nonce or hash is present'])
    expect(csp({ scriptSrc: ['\'unsafe-inline\'', NONCE] }).warnings).toEqual([
      '\'unsafe-inline\' in script-src is ignored by browsers that support nonces, and it is dropped from responses that never read cspNonce'
    ])
    expect(csp({ objectSrc: ['\'none\'', '\'self\''] }).warnings).toEqual(['\'none\' in object-src is ignored because other sources are listed'])
    expect(csp({ objectSrc: ['\'NONE\''] }).warnings).toEqual([])
    expect(csp({ scriptSrc: ['\'none\'', NONCE] }).warnings).toContain('\'none\' in script-src is ignored because other sources are listed')
    expect(csp({ scriptSrc: ['\'self\'', '\'nonce-abc\''] }).warnings).toEqual([
      'a static \'nonce-...\' in script-src is the same on every response; use ContentSecurityPolicy.NONCE'
    ])
    // The default `style-src ... 'unsafe-inline'` without nonce/hash does not warn.
    expect(csp({}).warnings).toEqual([])
  })

  test('NONCE only in default-src warns for each script/style directive that does not inherit it (CSP3 §6.8.1)', () => {
    // With the defaults, script-src and style-src always exist.
    expect(csp({ defaultSrc: ['\'self\'', NONCE] }).warnings).toEqual([
      'NONCE in default-src is not used for script-src; add ContentSecurityPolicy.NONCE to script-src',
      'NONCE in default-src is not used for style-src; add ContentSecurityPolicy.NONCE to style-src'
    ])
    expect(csp({ defaultSrc: [NONCE], scriptSrc: [NONCE], styleSrc: [NONCE], scriptSrcElem: ['\'self\''], styleSrcElem: ['\'self\''] }).warnings).toEqual([
      'NONCE in default-src is not used for script-src-elem; add ContentSecurityPolicy.NONCE to script-src-elem',
      'NONCE in default-src is not used for style-src-elem; add ContentSecurityPolicy.NONCE to style-src-elem'
    ])
    // Without script-src/style-src the fallback works: nothing to warn about.
    expect(csp({ defaultSrc: [NONCE] }, { useDefaults: false }).warnings).toEqual([])
    expect(csp({ defaultSrc: [NONCE], scriptSrc: [NONCE], styleSrc: [NONCE] }).warnings).toEqual([])
  })
})

describe('HelmetHeaders', () => {
  test('Strict-Transport-Security', () => {
    expect(HelmetHeaders.strictTransportSecurity()).toEqual(['Strict-Transport-Security', 'max-age=31536000; includeSubDomains'])
    expect(HelmetHeaders.strictTransportSecurity(true)?.[1]).toBe('max-age=31536000; includeSubDomains')
    expect(HelmetHeaders.strictTransportSecurity(false)).toBeNull()
    expect(HelmetHeaders.strictTransportSecurity({ maxAge: 1.9, includeSubDomains: false })?.[1]).toBe('max-age=1')
    expect(HelmetHeaders.strictTransportSecurity({ maxAge: 0 })?.[1]).toBe('max-age=0; includeSubDomains')
    expect(HelmetHeaders.strictTransportSecurity({ preload: true })?.[1]).toBe('max-age=31536000; includeSubDomains; preload')
    for (const maxAge of [-1, Number.NaN, Number.POSITIVE_INFINITY, '1y']) {
      expect(() => HelmetHeaders.strictTransportSecurity({ maxAge: maxAge as number })).toThrow('Please choose a positive integer')
    }
    expect(() => HelmetHeaders.strictTransportSecurity({ maxage: 1 } as never)).toThrow('Did you mean "maxAge"?')
    expect(() => HelmetHeaders.strictTransportSecurity({ includeSubdomains: true } as never)).toThrow('Did you mean "includeSubDomains"?')
    expect(() => HelmetHeaders.strictTransportSecurity({ preload: true, maxAge: 300 })).toThrow('hstspreload.org')
    // The exact hstspreload.org limit; fractions are truncated before the check.
    expect(HelmetHeaders.strictTransportSecurity({ preload: true, maxAge: 31536000 })?.[1]).toBe('max-age=31536000; includeSubDomains; preload')
    expect(HelmetHeaders.strictTransportSecurity({ preload: true, maxAge: 31536000.5 })?.[1]).toBe('max-age=31536000; includeSubDomains; preload')
    expect(() => HelmetHeaders.strictTransportSecurity({ preload: true, maxAge: 31535999 })).toThrow('hstspreload.org')
    expect(() => HelmetHeaders.strictTransportSecurity({ preload: true, maxAge: 31535999.9 })).toThrow('hstspreload.org')
    // RFC 6797 section 6.1.1: delta-seconds = 1*DIGIT; `1e21` would become `max-age=1e+21`.
    expect(HelmetHeaders.strictTransportSecurity({ maxAge: Number.MAX_SAFE_INTEGER })?.[1]).toBe(`max-age=${Number.MAX_SAFE_INTEGER}; includeSubDomains`)
    for (const maxAge of [1e21, Number.MAX_SAFE_INTEGER + 2, -0.5]) {
      expect(() => HelmetHeaders.strictTransportSecurity({ maxAge })).toThrow('Please choose a positive integer')
    }
    expect(() => HelmetHeaders.strictTransportSecurity({ preload: true, includeSubDomains: false })).toThrow('hstspreload.org')
    expect(() => HelmetHeaders.strictTransportSecurity({ preload: 1 } as never)).toThrow('preload must be a boolean')
    expect(() => HelmetHeaders.strictTransportSecurity('yes' as never)).toThrow('strictTransportSecurity must be an object')
  })

  test('X-Frame-Options', () => {
    expect(HelmetHeaders.xFrameOptions()).toEqual(['X-Frame-Options', 'SAMEORIGIN'])
    expect(HelmetHeaders.xFrameOptions({ action: 'Deny' as 'deny' })?.[1]).toBe('DENY')
    expect(HelmetHeaders.xFrameOptions({ action: 'SAMEORIGIN' })?.[1]).toBe('SAMEORIGIN')
    expect(() => HelmetHeaders.xFrameOptions({ action: 'ALLOW-FROM' as 'deny' })).toThrow('frame-ancestors')
    expect(() => HelmetHeaders.xFrameOptions({ action: 'nope' as 'deny' })).toThrow('must be one of "deny", "sameorigin", got "nope"')
    expect(() => HelmetHeaders.xFrameOptions({ action: 1 as never })).toThrow('got 1')
  })

  test('Referrer-Policy', () => {
    expect(HelmetHeaders.referrerPolicy()).toEqual(['Referrer-Policy', 'no-referrer'])
    expect(HelmetHeaders.referrerPolicy({ policy: '' })?.[1]).toBe('')
    expect(HelmetHeaders.referrerPolicy({ policy: [''] })?.[1]).toBe('')
    // '' in a list would give `,origin` / `no-referrer,`: a malformed value.
    expect(() => HelmetHeaders.referrerPolicy({ policy: ['', 'origin'] })).toThrow('can only be "" on its own')
    expect(() => HelmetHeaders.referrerPolicy({ policy: ['no-referrer', ''] })).toThrow('can only be "" on its own')
    expect(HelmetHeaders.referrerPolicy({ policy: ['origin', 'unsafe-url'] })?.[1]).toBe('origin,unsafe-url')
    expect(() => HelmetHeaders.referrerPolicy({ policy: [] })).toThrow('empty list')
    expect(() => HelmetHeaders.referrerPolicy({ policy: ['origin', 'origin'] })).toThrow('more than once')
    expect(() => HelmetHeaders.referrerPolicy({ policy: 'nope' as 'origin' })).toThrow('must be one of')
    expect(() => HelmetHeaders.referrerPolicy({ policies: [] } as never)).toThrow('unknown option "policies" in referrerPolicy')
  })

  test('cross-origin policies', () => {
    expect(HelmetHeaders.crossOriginOpenerPolicy()).toEqual(['Cross-Origin-Opener-Policy', 'same-origin'])
    expect(HelmetHeaders.crossOriginOpenerPolicy({ policy: 'noopener-allow-popups' })?.[1]).toBe('noopener-allow-popups')
    expect(HelmetHeaders.crossOriginResourcePolicy({ policy: 'same-site' })?.[1]).toBe('same-site')
    expect(HelmetHeaders.crossOriginEmbedderPolicy()).toBeNull()
    expect(HelmetHeaders.crossOriginEmbedderPolicy(false)).toBeNull()
    expect(HelmetHeaders.crossOriginEmbedderPolicy({ policy: 'credentialless' })?.[1]).toBe('credentialless')
    expect(() => HelmetHeaders.crossOriginOpenerPolicy({ policy: 'x' as 'unsafe-none' })).toThrow('crossOriginOpenerPolicy.policy')
    expect(() => HelmetHeaders.crossOriginResourcePolicy({ policy: 'x' as 'same-site' })).toThrow('crossOriginResourcePolicy.policy')
    expect(() => HelmetHeaders.crossOriginEmbedderPolicy({ policy: 'x' as 'unsafe-none' })).toThrow('crossOriginEmbedderPolicy.policy')
  })

  test('toggles and small headers', () => {
    expect(HelmetHeaders.xContentTypeOptions()).toEqual(['X-Content-Type-Options', 'nosniff'])
    expect(HelmetHeaders.originAgentCluster(true)).toEqual(['Origin-Agent-Cluster', '?1'])
    expect(HelmetHeaders.xDownloadOptions(false)).toBeNull()
    expect(HelmetHeaders.xXssProtection()).toEqual(['X-XSS-Protection', '0'])
    expect(() => HelmetHeaders.xXssProtection('on' as never)).toThrow('xXssProtection must be a boolean')
    expect(HelmetHeaders.xDnsPrefetchControl()).toEqual(['X-DNS-Prefetch-Control', 'off'])
    expect(HelmetHeaders.xDnsPrefetchControl(false)).toBeNull()
    expect(HelmetHeaders.xPermittedCrossDomainPolicies({ permittedPolicies: 'master-only' })?.[1]).toBe('master-only')
    expect(HelmetHeaders.xPermittedCrossDomainPolicies(false)).toBeNull()
    expect(() => HelmetHeaders.xPermittedCrossDomainPolicies({ permittedPolicies: 'x' as 'all' })).toThrow('permittedPolicies')
  })

  test('Permissions-Policy', () => {
    expect(HelmetHeaders.permissionsPolicy()).toBeNull()
    expect(HelmetHeaders.permissionsPolicy(false)).toBeNull()
    expect(HelmetHeaders.permissionsPolicy({})).toBeNull()
    expect(HelmetHeaders.permissionsPolicy({ camera: false, microphone: true, usb: ['self'], 'publickey-credentials-get': ['*', 'http://a.test:8080'] })).toEqual([
      'Permissions-Policy', 'camera=(), microphone=*, usb=(self), publickey-credentials-get=(* "http://a.test:8080")'
    ])
    // `src` only exists in the iframe `allow` attribute (Permissions Policy section 5.2).
    expect(() => HelmetHeaders.permissionsPolicy({ camera: ['src' as 'self'] })).toThrow('is not "self", "*" or a serialized http(s) origin')
    expect(() => HelmetHeaders.permissionsPolicy({ Camera: [] })).toThrow('invalid feature name')
    expect(() => HelmetHeaders.permissionsPolicy({ camera: 'self' as never })).toThrow('must be a list')
    expect(() => HelmetHeaders.permissionsPolicy({ camera: ['https://a.test/path'] })).toThrow('serialized http(s) origin')
    expect(() => HelmetHeaders.permissionsPolicy({ camera: ['wss://a.test' as 'https://a.test'] })).toThrow('serialized http(s) origin')
    expect(HelmetHeaders.permissionsPolicy({ camera: ['http://a.test:8080'] })).toEqual(['Permissions-Policy', 'camera=("http://a.test:8080")'])
    expect(() => HelmetHeaders.permissionsPolicy({ camera: ['https://a"b.test' as 'self'] })).toThrow('serialized http(s) origin')
    expect(() => HelmetHeaders.permissionsPolicy({ camera: ['not a url' as 'self'] })).toThrow('serialized http(s) origin')
    expect(() => HelmetHeaders.permissionsPolicy({ camera: [1 as never] })).toThrow('has 1')
    expect(() => HelmetHeaders.permissionsPolicy(true as never)).toThrow('permissionsPolicy must be an object')
  })
})

describe('HelmetPolicy', () => {
  test('defaults and apply() on a raw Headers', () => {
    const policy = new HelmetPolicy()
    const headers = new Headers({ 'X-Powered-By': 'x', 'referrer-policy': 'origin' })
    policy.apply(headers)
    expect(headers.get('x-powered-by')).toBeNull()
    expect(headers.get('referrer-policy')).toBe('origin')
    expect(Object.fromEntries(headers)).toMatchObject(Object.fromEntries(Object.entries(HelmetHeaders.DEFAULTS)
      .filter(([name]) => name !== 'Referrer-Policy')
      .map(([name, value]) => [name.toLowerCase(), value])))
    expect(policy.headers).toHaveLength(11)
    expect(policy.removePoweredBy).toBe(true)
    expect(policy.warnings).toEqual([])
  })

  test('route overrides: replace per header, true restores defaults, CSP merges', () => {
    const app: HelmetOptions = {
      xFrameOptions: { action: 'deny' },
      contentSecurityPolicy: { directives: { scriptSrc: ['https://a.test'] } },
      xPoweredBy: false
    }
    const base = HelmetPolicy.for(app)
    const route = HelmetPolicy.for(app, { xFrameOptions: true, contentSecurityPolicy: { directives: { imgSrc: null } } })
    const value = (policy: HelmetPolicy, name: string) => policy.headers.find(([header]) => header === name)?.[1]
    expect(value(base, 'X-Frame-Options')).toBe('DENY')
    expect(value(route, 'X-Frame-Options')).toBe('SAMEORIGIN')
    expect(route.csp?.directives.get('script-src')).toEqual(['https://a.test'])
    expect(route.csp?.directives.has('img-src')).toBe(false)
    expect(route.removePoweredBy).toBe(false)
    // A route without CSP inherits the app instance; `true` goes back to the defaults; `false` turns it off.
    expect(HelmetPolicy.for(app, { xFrameOptions: false }).csp).toBe(base.csp)
    expect(HelmetPolicy.for(app, { contentSecurityPolicy: true }).csp?.value()).toBe(HelmetHeaders.DEFAULTS['Content-Security-Policy'])
    expect(HelmetPolicy.for(app, { contentSecurityPolicy: false }).csp).toBeNull()
    // App without CSP: an object on the route starts from the defaults.
    const noCsp: HelmetOptions = { contentSecurityPolicy: false }
    expect(HelmetPolicy.for(noCsp, { contentSecurityPolicy: { directives: { sandbox: [] } } }).csp?.value()).toEndWith(';sandbox')
  })

  test('option validation', () => {
    expect(() => new HelmetPolicy({ frameguard: {} } as never)).toThrow('Did you mean "xFrameOptions"?')
    expect(() => new HelmetPolicy({ typo: 1 } as never)).toThrow('Known options: contentSecurityPolicy')
    expect(() => new HelmetPolicy({ xPoweredBy: 'no' } as never)).toThrow('xPoweredBy must be a boolean')
    expect(() => new HelmetPolicy([] as never)).toThrow('options must be an object')
    expect(() => HelmetPolicy.for({}, true as never)).toThrow('route options must be an object')
  })

  test('the user options are never mutated', () => {
    const options: HelmetOptions = { contentSecurityPolicy: { directives: { scriptSrc: ['\'self\''] } } }
    const snapshot = structuredClone(options)
    HelmetPolicy.for(options, { contentSecurityPolicy: { directives: { scriptSrc: null } } })
    expect(options).toEqual(snapshot)
  })
})

describe('HelmetValidation', () => {
  test('show and section', () => {
    expect(HelmetValidation.show('a')).toBe('"a"')
    expect(HelmetValidation.show(undefined)).toBe('undefined')
    expect(HelmetValidation.section('x', undefined)).toEqual({})
    expect(HelmetValidation.section('x', false)).toBeNull()
  })
})
