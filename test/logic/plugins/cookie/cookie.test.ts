import { describe, expect, test } from 'bun:test'
import { inspect } from 'node:util'
import {
  CookieError,
  CookieSigner,
  DEFAULT_COOKIE_OPTIONS,
  type CookieErrorCode
} from '../../../../plugins/cookie/src/index'
import { DEFAULT_COOKIE_CONFIG } from '../../../../plugins/cookie/src/controllers/cookieDefaults'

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

describe('CookieSigner', () => {
  const signer = new CookieSigner(['new-secret', 'old-secret'], { allowWeakSecrets: true })
  const old = new CookieSigner('old-secret', { allowWeakSecrets: true })

  test('a short secret is refused unless allowWeakSecrets is set', () => {
    for (const secrets of ['secret', 'x'.repeat(31), ['x'.repeat(32), 'short']]) {
      expect(codeOf(() => new CookieSigner(secrets))).toBe('SECRET_TOO_SHORT')
      expect(codeOf(() => new CookieSigner(secrets, { allowWeakSecrets: false }))).toBe('SECRET_TOO_SHORT')
    }
    expect(CookieSigner.MIN_SECRET_BYTES).toBe(32)
    expect(new CookieSigner('x'.repeat(32)).hasWeakSecret).toBe(false)
    expect(new CookieSigner(['x'.repeat(32), 'short'], { allowWeakSecrets: true }).hasWeakSecret).toBe(true)
    expect(new CookieSigner('é'.repeat(16)).hasWeakSecret).toBe(false)
  })

  test('normalises secrets and rejects invalid ones', () => {
    expect(new CookieSigner('s', { allowWeakSecrets: true }).size).toBe(1)
    expect(signer.size).toBe(2)
    expect(codeOf(() => new CookieSigner([]))).toBe('SECRET_MISSING')
    expect(codeOf(() => new CookieSigner(''))).toBe('INVALID_SECRET')
    expect(codeOf(() => new CookieSigner(['ok', '']))).toBe('INVALID_SECRET')
    expect(codeOf(() => new CookieSigner([1 as never]))).toBe('INVALID_SECRET')
  })

  test('never exposes the secrets through JSON, inspect or own keys', () => {
    const secret = 'topsecret-value-that-must-not-leak!!'
    const leaky = new CookieSigner([secret, 'older-secret-value'], { allowWeakSecrets: true })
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
  })

  test('sign format is value.base64(43) and deterministic', () => {
    const signed = signer.sign('session', 'v')
    expect(signed).toMatch(/^v\.[A-Za-z0-9+/]{43}$/)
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
    expect(new CookieSigner('an-unrelated-secret-with-32-bytes-min!').verify('session', signed)).toBeUndefined()
  })

  test('names must be tokens, so "name=value" is unambiguous under the MAC', () => {
    // Otherwise sign('a=b', 'c') and unsign('a', 'b=c.<mac>') would share a MAC input.
    const forged = signer.sign('a', 'c').replace(/^c/, 'b=c')
    expect(codeOf(() => signer.sign('a=b', 'c'))).toBe('INVALID_NAME')
    expect(signer.unsign('a', forged)).toBeUndefined()
    for (const name of ['a=b', '', 'a b', 'a;b']) {
      expect(codeOf(() => signer.sign(name, 'v'))).toBe('INVALID_NAME')
      expect(signer.unsign(name, signer.sign('a', 'v'))).toBeUndefined()
    }
  })


})
