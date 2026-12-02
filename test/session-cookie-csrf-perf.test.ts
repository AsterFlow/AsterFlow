import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import * as crypto from 'node:crypto'
import { CookieParser, CookieSigner } from '../plugins/cookie/src/index'
import { CsrfTokens } from '../plugins/csrf/src/controllers/CsrfTokens'
import { MemoryStore } from '../plugins/session/src/index'
import { SessionManager } from '../plugins/session/src/controllers/SessionManager'
import type { AnyAsterRequest } from '../packages/request/src/index'
import type { AsterResponse } from '../packages/response/src/index'

describe('CookieParser memoization', () => {
  test('returns the same frozen object for the same header (string or list)', () => {
    const first = CookieParser.parse('memo=1; other=2')
    expect(CookieParser.parse('memo=1; other=2')).toBe(first)
    expect(CookieParser.parse(['memo=1', 'other=2'])).toBe(first)
    expect(Object.isFrozen(first)).toBe(true)
    expect(CookieParser.parse('')).toBe(CookieParser.parse(undefined))
  })

  test('evicts the oldest entry when full and does not cache oversized headers', () => {
    const first = CookieParser.parse('evict=first')
    for (let i = 0; i < CookieParser.CACHE_SIZE; i++) CookieParser.parse(`fill=${i}`)
    const again = CookieParser.parse('evict=first')
    expect(again).not.toBe(first)
    expect(again).toEqual(first)
    const big = `big=${'x'.repeat(CookieParser.CACHE_MAX_LENGTH)}`
    expect(CookieParser.parse(big)).not.toBe(CookieParser.parse(big))
    expect(CookieParser.parse(big).big).toHaveLength(CookieParser.CACHE_MAX_LENGTH)
  })
})

describe('CookieSigner unsign cache', () => {
  afterEach(() => setSystemTime())

  test('memoizes successes only, keyed by name', () => {
    const signer = new CookieSigner('s'.repeat(32))
    const signed = signer.sign('a', 'cached')
    const spy = spyOn(crypto, 'timingSafeEqual')
    try {
      const first = signer.unsign('a', signed)
      expect(signer.unsign('a', signed)).toBe(first!)
      expect(spy).toHaveBeenCalledTimes(1)
      expect(signer.unsign('b', signed)).toBeUndefined()
      expect(signer.unsign('b', signed)).toBeUndefined()
      expect(spy).toHaveBeenCalledTimes(3)
    } finally {
      spy.mockRestore()
    }
  })

  test('a rotated secret (new signer) does not reuse old results', () => {
    const old = new CookieSigner('old'.repeat(11))
    const signed = old.sign('a', 'v')
    expect(old.unsign('a', signed)?.value).toBe('v')
    expect(new CookieSigner('new'.repeat(11)).unsign('a', signed)).toBeUndefined()
  })

  test('an expiring hit is re-checked against the clock', () => {
    const signer = new CookieSigner('e'.repeat(32))
    setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const signed = signer.sign('a', 'v', { maxAge: 10 })
    expect(signer.unsign('a', signed)?.value).toBe('v')
    expect(signer.unsign('a', signed)?.value).toBe('v')
    setSystemTime(new Date('2026-01-01T00:00:11Z'))
    expect(signer.unsign('a', signed)).toBeUndefined()
    expect(signer.unsign('a', signed)).toBeUndefined()
  })

  test('stays bounded', () => {
    const signer = new CookieSigner('b'.repeat(32))
    const first = signer.sign('a', 'v0')
    const result = signer.unsign('a', first)
    for (let i = 1; i <= 1024; i++) signer.unsign('a', signer.sign('a', `v${i}`))
    const again = signer.unsign('a', first)
    expect(again).not.toBe(result!)
    expect(again).toEqual(result!)
  })
})

describe('CsrfTokens bind cache', () => {
  test('hashes a session once and evicts when full', () => {
    const signer = new CookieSigner('c'.repeat(32))
    const spy = spyOn(crypto, 'createHash')
    try {
      const token = CsrfTokens.sign(signer, '_csrf', 'bind-session')
      expect(CsrfTokens.verify(signer, '_csrf', 'bind-session', token)).toEqual({ rotated: false })
      expect(CsrfTokens.verify(signer, '_csrf', 'other', token)).toBeUndefined()
      expect(spy).toHaveBeenCalledTimes(2)
      for (let i = 0; i < CsrfTokens.BIND_CACHE_SIZE; i++) CsrfTokens.sign(signer, '_csrf', `fill-${i}`)
      expect(CsrfTokens.verify(signer, '_csrf', 'bind-session', CsrfTokens.sign(signer, '_csrf', 'bind-session'))).toEqual({ rotated: false })
    } finally {
      spy.mockRestore()
    }
  })
})

describe('SessionManager.finalize fast path', () => {
  test('is a synchronous no-op when the session was never used', () => {
    const request = { locals: {} } as unknown as AnyAsterRequest
    expect(SessionManager.finalize(request, {} as AsterResponse)).toBeUndefined()
  })

  test('does not call the store when there is nothing stale', async () => {
    const store = new MemoryStore({ cleanupInterval: 0 })
    const destroy = spyOn(store, 'destroy')
    const state = SessionManager.resolve({ secrets: 'd'.repeat(32), store })
    const proto = {}
    SessionManager.install(state, {}, proto)
    const request = Object.assign(Object.create(proto) as object, { locals: {}, getHeaders: () => ({}) }) as unknown as AnyAsterRequest
    await SessionManager.session(request)
    const response = { getStatus: () => 200, appendCookie: () => response } as unknown as AsterResponse
    await SessionManager.finalize(request, response)
    expect(destroy).not.toHaveBeenCalled()
  })
})
