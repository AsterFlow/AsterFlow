import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import * as crypto from 'node:crypto'
import { inspect } from 'node:util'
import {
  CookieError,
  CookieParser,
  CookieSerializer,
  CookieSigner,
  CookieValidation,
  DEFAULT_COOKIE_CONFIG,
  DEFAULT_COOKIE_OPTIONS,
  type CookieErrorCode,
  type CookieOptions
} from '../plugins/cookie/src/index'

const codeOf = (fn: () => unknown): CookieErrorCode | undefined => {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(CookieError)
    expect((error as CookieError).name).toBe('CookieError')
    return (error as CookieError).code
  }
  return undefined
}

// Relógio fixo: `Expires` é limitado a agora + 400 dias e assinaturas com `maxAge` dependem de `Date.now()`.
const NOW = Date.UTC(2029, 5, 1)
afterEach(() => {
  setSystemTime()
})

describe('CookieError and defaults', () => {
  test('carries name, code and message', () => {
    const error = new CookieError('bad', 'INVALID_NAME')
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('CookieError')
    expect(error.code).toBe('INVALID_NAME')
    expect(error.message).toBe('bad')
  })

  test('default config is Path=/; HttpOnly; SameSite=Lax', () => {
    expect(DEFAULT_COOKIE_CONFIG).toEqual({ defaults: { path: '/', httpOnly: true, sameSite: 'lax' } })
    expect(Object.isFrozen(DEFAULT_COOKIE_OPTIONS)).toBe(true)
  })
})

describe('CookieParser.parse', () => {
  test('empty input gives an empty null-prototype object', () => {
    for (const header of [undefined, null, '', 'a']) {
      const cookies = CookieParser.parse(header)
      expect(Object.keys(cookies)).toEqual([])
      expect(Object.getPrototypeOf(cookies)).toBeNull()
      expect(Object.isFrozen(cookies)).toBe(true)
    }
  })

  test('the result is frozen', () => {
    const cookies = CookieParser.parse('a=1') as Record<string, string>
    expect(Object.isFrozen(cookies)).toBe(true)
    expect(() => {
      cookies.a = 'mut'
    }).toThrow(TypeError)
    expect(cookies.a).toBe('1')
  })

  test('first duplicate wins, segments without "=" and empty names are skipped', () => {
    expect({ ...CookieParser.parse('a=1; a=2') }).toEqual({ a: '1' })
    expect({ ...CookieParser.parse('a; b=2') }).toEqual({ b: '2' })
    expect({ ...CookieParser.parse('=x; b=2') }).toEqual({ b: '2' })
    expect({ ...CookieParser.parse('a=') }).toEqual({ a: '' })
  })

  test('trims SP/HTAB around name and value, keeps "=" inside values', () => {
    expect({ ...CookieParser.parse(' a = 1 ;\tb\t=\t2\t') }).toEqual({ a: '1', b: '2' })
    // Só SP/HTAB (RFC 6265 §5.4): NBSP e \v ficam, ao contrário de String.prototype.trim().
    expect({ ...CookieParser.parse('a=\u00a0x\u00a0; b=\vy') }).toEqual({ a: '\u00a0x\u00a0', b: '\u000by' })
    expect({ ...CookieParser.parse('t=x=y==') }).toEqual({ t: 'x=y==' })
  })

  test('strips one pair of surrounding DQUOTEs (RFC 6265 §4.1.1)', () => {
    expect({ ...CookieParser.parse('a="b"; c=" d "; e=""; f="; g="h; i=j"; k=""l""') })
      .toEqual({ a: 'b', c: ' d ', e: '', f: '"', g: '"h', i: 'j"', k: '"l"' })
    expect(CookieParser.parse('a="hello%20world"').a).toBe('hello world')
  })

  test('decodes percent-encoding safely', () => {
    expect(CookieParser.parse('a=hello%20world').a).toBe('hello world')
    expect(CookieParser.parse('a=%E0%A4%A').a).toBe('%E0%A4%A')
    expect(CookieParser.parse('a=plus+sign').a).toBe('plus+sign')
  })

  test('header lists are joined like Node does', () => {
    expect({ ...CookieParser.parse(['a=1', 'b=2; a=3']) }).toEqual({ a: '1', b: '2' })
    expect({ ...CookieParser.parse([]) }).toEqual({})
  })

  test('Fetch-style comma-joined headers are a documented limitation', () => {
    expect({ ...CookieParser.parse('a=1, b=2') }).toEqual({ a: '1, b=2' })
  })

  test('__proto__ and constructor are plain own keys', () => {
    const cookies = CookieParser.parse('__proto__=x; constructor=y; toString=z')
    expect(Object.getPrototypeOf(cookies)).toBeNull()
    expect(Object.keys(cookies)).toEqual(['__proto__', 'constructor', 'toString'])
    expect(cookies['constructor' as string]).toBe('y')
    expect(({} as Record<string, unknown>).x).toBeUndefined()
    expect(Object.hasOwn(Object.prototype, 'x')).toBe(false)
  })

  test('decode keeps values without "%" and invalid sequences', () => {
    expect(CookieParser.decode('abc')).toBe('abc')
    expect(CookieParser.decode('%C3%A9')).toBe('é')
    expect(CookieParser.decode('%zz')).toBe('%zz')
  })
})

describe('CookieSerializer', () => {
  test('serializes every attribute in jshttp order', () => {
    setSystemTime(new Date(NOW))
    const expires = new Date(Date.UTC(2030, 0, 2, 3, 4, 5))
    expect(CookieSerializer.serialize('id', 'v', {
      maxAge: 60,
      domain: 'example.com',
      path: '/app',
      expires,
      httpOnly: true,
      secure: true,
      partitioned: true,
      priority: 'high',
      sameSite: 'none'
    })).toBe('id=v; Max-Age=60; Domain=example.com; Path=/app; Expires=Wed, 02 Jan 2030 03:04:05 GMT; HttpOnly; Secure; Partitioned; Priority=High; SameSite=None')
  })

  test('bare cookie and boolean/case variants', () => {
    expect(CookieSerializer.serialize('a', 'b')).toBe('a=b')
    expect(CookieSerializer.serialize('a', 'b', { sameSite: true })).toBe('a=b; SameSite=Strict')
    expect(CookieSerializer.serialize('a', 'b', { sameSite: false })).toBe('a=b')
    expect(CookieSerializer.serialize('a', 'b', { sameSite: 'Lax' })).toBe('a=b; SameSite=Lax')
    expect(CookieSerializer.serialize('a', 'b', { sameSite: 'None', secure: true })).toBe('a=b; Secure; SameSite=None')
    expect(CookieSerializer.serialize('a', 'b', { priority: 'Low' })).toBe('a=b; Priority=Low')
    expect(CookieSerializer.serialize('a', 'b', { httpOnly: false, secure: false })).toBe('a=b')
    expect(CookieSerializer.serialize('a', 'b', { domain: '.Sub.example.com' })).toBe('a=b; Domain=.Sub.example.com')
    // Bordas aceitas: caracteres permitidos no Path e um Domain com exatamente 1024 chars.
    expect(CookieSerializer.serialize('a', 'v', { path: '/a=b:~' })).toBe('a=v; Path=/a=b:~')
    const domain1024 = `.${Array.from({ length: 16 }, () => 'a'.repeat(63)).join('.')}`
    expect(domain1024.length).toBe(1024)
    expect(CookieSerializer.serialize('a', 'v', { domain: domain1024 })).toBe(`a=v; Domain=${domain1024}`)
  })

  test('Max-Age and Expires are capped at 400 days', () => {
    setSystemTime(new Date(NOW))
    expect(CookieSerializer.MAX_AGE).toBe(400 * 24 * 60 * 60)
    expect(CookieSerializer.serialize('a', 'b', { maxAge: 31_536_000 * 10 })).toBe('a=b; Max-Age=34560000')
    expect(CookieSerializer.serialize('a', 'b', { maxAge: 34_560_000 })).toBe('a=b; Max-Age=34560000')
    // RFC 6265 §4.1.1: Max-Age negativo sai como 0 (mesma expiração imediata, dentro da gramática).
    expect(CookieSerializer.serialize('a', 'b', { maxAge: -5 })).toBe('a=b; Max-Age=0')
    expect(CookieSerializer.serialize('a', 'b', { maxAge: 0 })).toBe('a=b; Max-Age=0')
    const cap = new Date(NOW + 34_560_000_000).toUTCString()
    expect(CookieSerializer.serialize('a', 'b', { expires: new Date(Date.UTC(9999, 0, 1)) })).toBe(`a=b; Expires=${cap}`)
    const near = new Date(NOW + 1000)
    expect(CookieSerializer.serialize('a', 'b', { expires: near })).toBe(`a=b; Expires=${near.toUTCString()}`)
  })

  test('Expires range bounds are exact', () => {
    setSystemTime(new Date(NOW))
    expect(CookieSerializer.serialize('a', 'b', { expires: new Date(Date.UTC(1601, 0, 1)) })).toBe('a=b; Expires=Mon, 01 Jan 1601 00:00:00 GMT')
    expect(CookieSerializer.serialize('a', 'b', { expires: new Date(Date.UTC(10000, 0, 1) - 1) })).toStartWith('a=b; Expires=')
    expect(codeOf(() => CookieSerializer.serialize('a', 'b', { expires: new Date(Date.UTC(1601, 0, 1) - 1) }))).toBe('INVALID_OPTION')
    expect(codeOf(() => CookieSerializer.serialize('a', 'b', { expires: new Date(Date.UTC(10000, 0, 1)) }))).toBe('INVALID_OPTION')
  })

  test('mergeOptions ignores undefined keys', () => {
    const defaults = { path: '/', httpOnly: true, sameSite: 'lax' as const }
    expect(CookieSerializer.mergeOptions(defaults, { path: undefined, httpOnly: undefined, secure: true }))
      .toEqual({ path: '/', httpOnly: true, sameSite: 'lax', secure: true })
    expect(CookieSerializer.mergeOptions(defaults, undefined, { httpOnly: false })).toEqual({ path: '/', httpOnly: false, sameSite: 'lax' })
    expect(CookieSerializer.mergeOptions()).toEqual({})
  })

  test('lifetime reads maxAge first, then expires, capped at MAX_AGE', () => {
    setSystemTime(new Date(NOW))
    expect(CookieSerializer.lifetime({})).toBeUndefined()
    expect(CookieSerializer.lifetime({ maxAge: 60, expires: new Date(NOW + 10_000) })).toBe(60)
    expect(CookieSerializer.lifetime({ maxAge: 0 })).toBeUndefined()
    expect(CookieSerializer.lifetime({ maxAge: 10 ** 9 })).toBe(CookieSerializer.MAX_AGE)
    expect(CookieSerializer.lifetime({ expires: new Date(NOW + 1500) })).toBe(2)
    expect(CookieSerializer.lifetime({ expires: new Date(NOW - 1) })).toBeUndefined()
    expect(CookieSerializer.lifetime({ expires: 'x' as never })).toBeUndefined()
  })

  test('maxAge zero and negative are accepted and emitted as Max-Age=0 (expire)', () => {
    expect(CookieSerializer.serialize('a', '', { maxAge: 0 })).toBe('a=; Max-Age=0')
    expect(CookieSerializer.serialize('a', '', { maxAge: -1 })).toBe('a=; Max-Age=0')
  })

  test('encodes values and round-trips through the parser', () => {
    const value = 'olá; mundo "x",\\ 🍪'
    const line = CookieSerializer.serialize('a', value)
    expect(line.slice(2)).toMatch(/^[A-Za-z0-9\-_.!~*'()%]*$/)
    expect(CookieParser.parse(line).a).toBe(value)
    expect(CookieSerializer.encode('a b')).toBe('a%20b')
  })

  test('attributes() returns only the attribute string', () => {
    expect(CookieSerializer.attributes('a', { path: '/' })).toBe('; Path=/')
    expect(CookieSerializer.attributes('a')).toBe('')
  })

  test('constants', () => {
    expect(CookieSerializer.MAX_SIZE).toBe(4096)
    expect(CookieSerializer.MAX_ATTRIBUTE_SIZE).toBe(1024)
    expect(CookieSerializer.NAME.test('a-b_c.d')).toBe(true)
  })

  test('invalid names', () => {
    for (const name of ['', 'a b', 'a;b', 'a=b', 'ação', 'a"b', 'a,b']) {
      expect(codeOf(() => CookieSerializer.serialize(name, 'v'))).toBe('INVALID_NAME')
    }
    expect(codeOf(() => CookieSerializer.serialize(1 as never, 'v'))).toBe('INVALID_NAME')
  })

  test('invalid values', () => {
    expect(codeOf(() => CookieSerializer.serialize('a', 1 as never))).toBe('INVALID_VALUE')
    expect(codeOf(() => CookieSerializer.serialize('a', '\uD800'))).toBe('INVALID_VALUE')
  })

  test('invalid options', () => {
    const bad: CookieOptions[] = [
      { maxAge: 1.5 },
      { maxAge: Number.NaN },
      { maxAge: Number.POSITIVE_INFINITY },
      { expires: new Date('nope') },
      { expires: new Date(Date.UTC(1500, 0, 1)) },
      { expires: new Date(Date.UTC(10000, 0, 1)) },
      { expires: 'tomorrow' as never },
      { domain: 'exa mple.com' },
      { domain: '-bad.com' },
      { domain: `${'a'.repeat(1020)}.com` },
      // Labels válidos (DOMAIN casa), mas 1087 chars: só o limite de tamanho rejeita.
      { domain: Array.from({ length: 17 }, () => 'a'.repeat(63)).join('.') },
      { path: '/a;b' },
      { path: '/a\nb' },
      { path: '/a<b' },
      { path: '/a\x7fb' },
      { path: '/ção' },
      { path: `/${'a'.repeat(1024)}` },
      // RFC 6265 §5.2.4: vazio ou sem `/` inicial vira o default-path da requisição.
      { path: 'app' },
      { path: '' },
      { path: 1 as never },
      { domain: 123 as never },
      { sameSite: 'none' },
      { sameSite: 'foo' as never },
      { priority: 'urgent' as never },
      { partitioned: true }
    ]
    for (const options of bad) expect(codeOf(() => CookieSerializer.serialize('a', 'v', options))).toBe('INVALID_OPTION')
  })

  test('cookie prefixes', () => {
    expect(codeOf(() => CookieSerializer.serialize('__Secure-a', 'v'))).toBe('PREFIX_VIOLATION')
    expect(CookieSerializer.serialize('__Secure-a', 'v', { secure: true })).toBe('__Secure-a=v; Secure')
    expect(codeOf(() => CookieSerializer.serialize('__Host-a', 'v', { path: '/' }))).toBe('PREFIX_VIOLATION')
    expect(codeOf(() => CookieSerializer.serialize('__Host-a', 'v', { secure: true }))).toBe('PREFIX_VIOLATION')
    expect(codeOf(() => CookieSerializer.serialize('__Host-a', 'v', { secure: true, path: '/x' }))).toBe('PREFIX_VIOLATION')
    expect(codeOf(() => CookieSerializer.serialize('__Host-a', 'v', { secure: true, path: '/', domain: 'example.com' }))).toBe('PREFIX_VIOLATION')
    expect(CookieSerializer.serialize('__Host-a', 'v', { secure: true, path: '/' })).toBe('__Host-a=v; Path=/; Secure')
  })

  test('cookie prefixes match case-insensitively (6265bis §4.1.3)', () => {
    for (const name of ['__SECURE-a', '__secure-a', '__sEcUrE-a']) {
      expect(codeOf(() => CookieSerializer.serialize(name, 'v'))).toBe('PREFIX_VIOLATION')
    }
    for (const name of ['__HOST-x', '__host-x', '__HoSt-x']) {
      expect(codeOf(() => CookieSerializer.serialize(name, '1', { path: '/', httpOnly: true, sameSite: 'lax' }))).toBe('PREFIX_VIOLATION')
      expect(CookieSerializer.serialize(name, '1', { path: '/', secure: true })).toBe(`${name}=1; Path=/; Secure`)
    }
  })

  test('__Http- and __Host-Http- prefixes also require HttpOnly', () => {
    expect(codeOf(() => CookieSerializer.serialize('__Http-a', 'v', { secure: true }))).toBe('PREFIX_VIOLATION')
    expect(codeOf(() => CookieSerializer.serialize('__http-a', 'v', { httpOnly: true }))).toBe('PREFIX_VIOLATION')
    expect(CookieSerializer.serialize('__HTTP-a', 'v', { secure: true, httpOnly: true })).toBe('__HTTP-a=v; HttpOnly; Secure')
    expect(codeOf(() => CookieSerializer.serialize('__Host-Http-a', 'v', { secure: true, path: '/' }))).toBe('PREFIX_VIOLATION')
    expect(CookieSerializer.serialize('__Host-Http-a', 'v', { secure: true, path: '/', httpOnly: true })).toBe('__Host-Http-a=v; Path=/; HttpOnly; Secure')
  })

  test('name + value over 4096 bytes', () => {
    expect(CookieSerializer.serialize('a', 'x'.repeat(4095))).toHaveLength(4097)
    expect(codeOf(() => CookieSerializer.serialize('a', 'x'.repeat(4096)))).toBe('TOO_LARGE')
    expect(codeOf(() => CookieSerializer.serialize('a', 'é'.repeat(700)))).toBe('TOO_LARGE')
  })

  test('a value that fits can exceed 4096 bytes once signed', () => {
    const value = 'x'.repeat(4060)
    expect(CookieSerializer.serialize('a', value)).toHaveLength(4062)
    expect(codeOf(() => CookieSerializer.serialize('a', new CookieSigner('s').sign('a', value)))).toBe('TOO_LARGE')
  })
})

describe('CookieSigner', () => {
  const signer = new CookieSigner(['new-secret', 'old-secret'])
  const old = new CookieSigner('old-secret')

  test('weak secret detection', () => {
    expect(CookieSigner.MIN_SECRET_BYTES).toBe(32)
    expect(new CookieSigner('x'.repeat(32)).hasWeakSecret).toBe(false)
    expect(new CookieSigner(['x'.repeat(32), 'short']).hasWeakSecret).toBe(true)
    expect(new CookieSigner('é'.repeat(16)).hasWeakSecret).toBe(false)
  })

  test('normalises secrets and rejects invalid ones', () => {
    expect(new CookieSigner('s').size).toBe(1)
    expect(signer.size).toBe(2)
    expect(codeOf(() => new CookieSigner([]))).toBe('SECRET_MISSING')
    expect(codeOf(() => new CookieSigner(''))).toBe('INVALID_SECRET')
    expect(codeOf(() => new CookieSigner(['ok', '']))).toBe('INVALID_SECRET')
    expect(codeOf(() => new CookieSigner([1 as never]))).toBe('INVALID_SECRET')
  })

  test('never exposes the secrets through JSON, inspect or own keys', () => {
    const secret = 'topsecret-value-that-must-not-leak!!'
    const leaky = new CookieSigner([secret, 'older-secret-value'])
    expect(JSON.stringify(leaky)).toBe('{"secrets":2}')
    expect(JSON.stringify({ signer: leaky })).not.toContain('topsecret')
    expect(inspect(leaky)).toBe('CookieSigner { secrets: 2 [redacted] }')
    expect(inspect({ nested: leaky }, { depth: 5 })).not.toContain('topsecret')
    expect(Object.keys(leaky)).toEqual([])
    expect(Object.getOwnPropertyNames(leaky)).toEqual([])
    expect('secrets' in leaky).toBe(false)
  })

  test('unsign results are frozen', () => {
    const result = signer.unsign('session', signer.sign('session', 'v'))!
    expect(Object.isFrozen(result)).toBe(true)
    expect(() => {
      (result as { value: string }).value = 'mutated'
    }).toThrow(TypeError)
    setSystemTime(new Date(NOW))
    expect(Object.isFrozen(signer.unsign('session', signer.sign('session', 'v', { maxAge: 60 })))).toBe(true)
  })

  test('sign format is value.base64url(43) and deterministic', () => {
    const signed = signer.sign('session', 'v')
    expect(signed).toMatch(/^v\.[A-Za-z0-9_-]{43}$/)
    expect(signer.sign('session', 'v')).toBe(signed)
    expect(old.sign('session', 'v')).not.toBe(signed)
  })

  test('unsign with the primary and a rotated secret', () => {
    expect(signer.unsign('session', signer.sign('session', 'v'))).toEqual({ value: 'v', rotated: false })
    expect(signer.unsign('session', old.sign('session', 'v'))).toEqual({ value: 'v', rotated: true })
    expect(signer.verify('session', old.sign('session', 'v'))).toBe('v')
  })

  test('values with dots and empty values', () => {
    expect(signer.verify('a', signer.sign('a', 'x.y.z'))).toBe('x.y.z')
    expect(signer.verify('a', signer.sign('a', ''))).toBe('')
  })

  test('rejects tampering, malformed signatures and other cookie names', () => {
    const signed = signer.sign('session', 'v')
    const [, mac] = signed.split('.')
    expect(signer.unsign('session', `w.${mac}`)).toBeUndefined()
    expect(signer.unsign('session', 'v')).toBeUndefined()
    expect(signer.unsign('session', 'v.')).toBeUndefined()
    expect(signer.unsign('session', `v.${mac!.slice(1)}`)).toBeUndefined()
    expect(signer.unsign('session', `v.${mac!.slice(0, 42)}é`)).toBeUndefined()
    expect(signer.unsign('session', `v.${mac!.slice(0, 42)}${mac!.endsWith('A') ? 'B' : 'A'}`)).toBeUndefined()
    expect(signer.unsign('other', signed)).toBeUndefined()
    expect(signer.verify('session', 'garbage')).toBeUndefined()
    expect(new CookieSigner('unrelated').verify('session', signed)).toBeUndefined()
  })

  test('names must be tokens, so "name=value" is unambiguous under the MAC', () => {
    // Antes: sign('a=b', 'c') e unsign('a', 'b=c.<mac>') tinham a mesma entrada de MAC.
    const forged = signer.sign('a', 'c').replace(/^c/, 'b=c')
    expect(codeOf(() => signer.sign('a=b', 'c'))).toBe('INVALID_NAME')
    expect(signer.unsign('a', forged)).toBeUndefined()
    for (const name of ['a=b', '', 'a b', 'a;b', 1 as never]) {
      expect(codeOf(() => signer.sign(name, 'v'))).toBe('INVALID_NAME')
      expect(signer.unsign(name, signer.sign('a', 'v'))).toBeUndefined()
    }
  })

  test('sign rejects non-string values and unsign returns undefined for non-string input', () => {
    for (const value of [123, null, undefined, {}]) expect(codeOf(() => signer.sign('a', value as never))).toBe('INVALID_VALUE')
    for (const bad of [123, null, undefined, ['a.b'], {}]) expect(signer.unsign('a', bad as never)).toBeUndefined()
    expect(signer.verify('a', 123 as never)).toBeUndefined()
  })

  test('compares with timingSafeEqual', () => {
    const spy = spyOn(crypto, 'timingSafeEqual')
    try {
      signer.verify('session', old.sign('session', 'v'))
      expect(spy).toHaveBeenCalledTimes(2)
    } finally {
      spy.mockRestore()
    }
  })

  describe('server-side expiry (maxAge)', () => {
    test('embeds the expiry under the MAC and returns expiresAt', () => {
      setSystemTime(new Date(NOW))
      const signed = signer.sign('session', 'v.1', { maxAge: 60 })
      const stamp = (NOW / 1000 + 60).toString(36)
      expect(signed).toMatch(new RegExp(`^v\\.1\\.${stamp}\\.[A-Za-z0-9_-]{43}$`))
      expect(signer.unsign('session', signed)).toEqual({ value: 'v.1', rotated: false, expiresAt: new Date(NOW + 60_000) })
      expect(signer.unsign('session', old.sign('session', 'v', { maxAge: 60 }))).toEqual({ value: 'v', rotated: true, expiresAt: new Date(NOW + 60_000) })
    })

    test('rejects the value once it expires, even with a valid MAC', () => {
      setSystemTime(new Date(NOW))
      const signed = signer.sign('session', 'v', { maxAge: 60 })
      setSystemTime(new Date(NOW + 59_999))
      expect(signer.verify('session', signed)).toBe('v')
      setSystemTime(new Date(NOW + 60_000))
      expect(signer.verify('session', signed)).toBeUndefined()
    })

    test('the two formats never verify as each other', () => {
      setSystemTime(new Date(NOW))
      const expiring = signer.sign('session', 'v', { maxAge: 60 })
      const payload = expiring.slice(0, expiring.lastIndexOf('.'))
      // Sem `maxAge`, assinar `v.<stamp>` não produz o MAC de expiração (chave derivada diferente).
      expect(signer.sign('session', payload)).not.toBe(expiring)
      expect(signer.unsign('session', signer.sign('session', payload))).toEqual({ value: payload, rotated: false })
      // Um MAC de expiração não vale para outro nome nem com o carimbo alterado.
      expect(signer.unsign('other', expiring)).toBeUndefined()
      const mac = expiring.slice(expiring.lastIndexOf('.') + 1)
      expect(signer.unsign('session', `v.zzzzzz.${mac}`)).toBeUndefined()
      expect(signer.unsign('session', `v.NOT-A-STAMP.${mac}`)).toBeUndefined()
    })

    test('expiresAt embeds that exact instant (second precision, rounded up)', () => {
      setSystemTime(new Date(NOW))
      expect(NOW % 1000).toBe(0)
      const at = new Date(NOW + 90_000)
      expect(signer.unsign('session', signer.sign('session', 'v', { expiresAt: at }))).toEqual({ value: 'v', rotated: false, expiresAt: at })
      expect(signer.sign('session', 'v', { expiresAt: at })).toBe(signer.sign('session', 'v', { maxAge: 90 }))
      expect(signer.unsign('session', signer.sign('session', 'v', { expiresAt: new Date(NOW + 89_001) }))?.expiresAt).toEqual(at)
      // Menos de 1 s no futuro, dentro do segundo atual: válido, arredondado para o próximo segundo.
      for (const ms of [1, 300, 999]) {
        expect(signer.unsign('session', signer.sign('session', 'v', { expiresAt: new Date(NOW + ms) }))?.expiresAt).toEqual(new Date(NOW + 1000))
      }
    })

    test('expiresAt must be a valid future Date and excludes maxAge', () => {
      setSystemTime(new Date(NOW))
      for (const expiresAt of [new Date(NOW), new Date(NOW - 1), new Date('nope'), 'tomorrow' as never]) {
        expect(codeOf(() => signer.sign('a', 'b', { expiresAt }))).toBe('INVALID_OPTION')
      }
      expect(codeOf(() => signer.sign('a', 'b', { maxAge: 60, expiresAt: new Date(NOW + 60_000) }))).toBe('INVALID_OPTION')
    })

    test('the signed lifetime is capped at 400 days (MAX_AGE)', () => {
      setSystemTime(new Date(NOW))
      const cap = new Date(NOW + 34_560_000_000)
      for (const options of [{ maxAge: Number.MAX_SAFE_INTEGER }, { maxAge: 10 ** 12 }, { maxAge: 10 * 365 * 86_400 }, { expiresAt: new Date(Date.UTC(9999, 0, 1)) }]) {
        expect(signer.unsign('session', signer.sign('session', 'v', options))).toEqual({ value: 'v', rotated: false, expiresAt: cap })
      }
      expect(signer.unsign('session', signer.sign('session', 'v', { maxAge: 34_560_000 }))?.expiresAt).toEqual(cap)
      expect(signer.unsign('session', signer.sign('session', 'v', { maxAge: 34_559_999 }))?.expiresAt).toEqual(new Date(NOW + 34_559_999_000))
    })

    test('a stamp outside the Date range never verifies, even with a valid MAC', () => {
      setSystemTime(new Date(NOW))
      // Forja o MAC com a chave derivada (como um token emitido sem o limite de 400 dias).
      const key = crypto.createHmac('sha256', 'new-secret').update('asterflow.cookie.expiring').digest()
      const payload = 'v.zzzzzzzzzzz'
      const forged = `${payload}.${crypto.createHmac('sha256', key).update(`session=${payload}`).digest('base64url')}`
      expect(signer.unsign('session', forged)).toBeUndefined()
      // Controle: o mesmo método com um carimbo válido verifica.
      const okPayload = `v.${(NOW / 1000 + 60).toString(36)}`
      const ok = `${okPayload}.${crypto.createHmac('sha256', key).update(`session=${okPayload}`).digest('base64url')}`
      expect(signer.unsign('session', ok)).toEqual({ value: 'v', rotated: false, expiresAt: new Date(NOW + 60_000) })
    })

    test('maxAge must be a positive safe integer', () => {
      for (const maxAge of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(codeOf(() => signer.sign('a', 'b', { maxAge }))).toBe('INVALID_OPTION')
      }
    })
  })
})

describe('CookieValidation.issues', () => {
  test('zod issues keep only path and code', () => {
    const issues = [{ received: 'SECRET', code: 'invalid_enum_value', path: ['a', 0, { x: 1 }], message: 'received \'SECRET\'' }, null, { path: 'x' }]
    expect(CookieValidation.issues({ issues })).toEqual([
      { path: ['a', 0], code: 'invalid_enum_value' },
      { path: [], code: 'invalid' },
      { path: ['x'], code: 'invalid' }
    ])
  })

  test('tsh errors keep only path and code', () => {
    expect(CookieValidation.issues({ code: 'NOT_STRING', path: 'a.b', value: 'SECRET' })).toEqual([{ path: ['a', 'b'], code: 'NOT_STRING' }])
    expect(CookieValidation.issues({ code: 1, path: '' })).toEqual([{ path: [], code: 'invalid' }])
  })

  test('unknown errors become a generic issue', () => {
    for (const error of [undefined, null, 'not json', {}]) {
      expect(CookieValidation.issues(error)).toEqual([{ path: [], code: 'invalid' }])
    }
  })
})
