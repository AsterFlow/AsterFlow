import { beforeAll, describe, expect, test } from 'bun:test'
import { JWKSet, JWT, JWTError, JWTKey, LocalJWKSet, RemoteJWKSet, type JWTHeaderParameters } from '../plugins/jwt/src/index'
import { Base64Url } from '../plugins/jwt/src/controllers/Base64Url'

type Pair = { privateKey: CryptoKey, publicKey: CryptoKey }
type Jwk = Record<string, unknown>

type TestKey = { signer: JWTKey, jwk: Jwk, privateKey: CryptoKey }
let a: TestKey
let b: TestKey
let rsa: Jwk

async function makeKey(kid: string) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as Pair
  const jwk = { ...await crypto.subtle.exportKey('jwk', pair.publicKey), kid, use: 'sig', alg: 'ES256' } as Jwk
  return { signer: await JWTKey.fromCryptoKey(pair.privateKey, 'ES256', { kid }), jwk, privateKey: pair.privateKey }
}

const header = (kid?: string, alg = 'ES256') => ({ alg, ...(kid === undefined ? {} : { kid }) }) as JWTHeaderParameters

const code = async (run: Promise<unknown>) => {
  try {
    await run
  } catch (error) {
    expect(error).toBeInstanceOf(JWTError)
    return (error as JWTError).code
  }
  throw new Error('expected a JWTError')
}

beforeAll(async () => {
  a = await makeKey('a')
  b = await makeKey('b')
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign', 'verify']) as Pair
  rsa = { ...await crypto.subtle.exportKey('jwk', pair.publicKey), kid: 'r' } as Jwk
  // Without `alg`: the same RSA key serves RS* and PS*.
  delete rsa.alg
})

describe('LocalJWKSet', () => {
  test('selects by kid, or the single compatible key', async () => {
    const set = new LocalJWKSet({ keys: [a.jwk, b.jwk, rsa] as never })
    expect((await set.getKey(header('b'))).kid).toBe('b')
    expect((await set.getKey(header('r', 'RS256'))).alg).toBe('RS256')
    expect((await set.getKey(header(undefined, 'PS256'))).alg).toBe('PS256')
    expect(await set.getKey(header('b'))).toBe(await set.getKey(header('b')))
    expect(await code(set.getKey(header()))).toBe('JWKS_MULTIPLE_KEYS')
    expect((await set.getKeys(header())).map((key) => key.kid)).toEqual(['a', 'b'])
    expect(await code(set.getKey(header('zz')))).toBe('KEY_NOT_FOUND')
    expect(await code(new LocalJWKSet({ keys: [] }).getKey(header()))).toBe('KEY_NOT_FOUND')
  })

  test('skips keys that cannot verify this algorithm', async () => {
    const skipped = [
      null,
      'x',
      { ...a.jwk, use: 'enc' },
      { ...a.jwk, key_ops: ['encrypt'] },
      { ...a.jwk, d: 'private' },
      { ...a.jwk, alg: 'ES384' },
      { ...a.jwk, crv: 'P-384' },
      { kty: 'OKP', crv: 'Ed448', x: 'AA', kid: 'a' },
      { kty: 'EC', crv: 'secp256k1', x: 'AA', y: 'AA', kid: 'a' },
      { kty: 'oct', k: 'AAAA', kid: 'a' },
      { ...a.jwk, p: 'x' },
      { ...a.jwk, k: 'x' },
      { ...a.jwk, oth: [] }
    ]
    const set = new LocalJWKSet({ keys: [...skipped, { ...a.jwk, key_ops: ['verify'] }] as never })
    expect((await set.getKey(header('a'))).kid).toBe('a')
    expect(await code(new LocalJWKSet({ keys: skipped as never }).getKey(header('a')))).toBe('KEY_NOT_FOUND')
    expect(() => new LocalJWKSet({ keys: 'x' } as never)).toThrow(JWTError)
    expect(() => new LocalJWKSet(null as never)).toThrow(JWTError)
  })

  test('never yields symmetric keys: an HMAC secret in a public JWKS would let anyone forge tokens', async () => {
    const oct = { kty: 'oct', k: Base64Url.encode('s'.repeat(32)), kid: 'h', alg: 'HS256' }
    const set = new LocalJWKSet({ keys: [oct] as never })
    expect(await code(set.getKey(header('h', 'HS256')))).toBe('KEY_NOT_FOUND')
    expect(await code(set.getKey(header(undefined, 'HS256')))).toBe('KEY_NOT_FOUND')

    // Even with HS256 in the explicit allowlist, the JWKS is not consulted for HMAC.
    const jwt = new JWT({ jwks: { keys: [oct] as never }, verify: { algorithms: ['HS256'] } })
    const forged = await new JWT({ secret: 's'.repeat(32), sign: { kid: 'h' } }).sign({ exp: 2 ** 40 })
    expect(await code(jwt.verify(forged))).toBe('KEY_NOT_FOUND')
  })

  test('tries every candidate for a token without kid, bounded by MAX_CANDIDATES', async () => {
    const jwt = new JWT({ jwks: { keys: [a.jwk, b.jwk].map((jwk) => ({ ...jwk, kid: undefined })) as never } })
    // Signed by `b`, without `kid`: `a` is tried first and fails, `b` matches.
    const token = await new JWT({ privateKey: b.privateKey, algorithm: 'ES256' }).sign({ exp: 2 ** 40 })
    expect(JWT.decode(token).header.kid).toBeUndefined()
    expect((await jwt.verify(token)).payload.exp).toBe(2 ** 40)
    const stranger = await new JWT({ privateKey: (await makeKey('x')).privateKey, algorithm: 'ES256' }).sign({ exp: 2 ** 40 })
    expect(await code(jwt.verify(stranger))).toBe('SIGNATURE_INVALID')

    const many = Array.from({ length: JWKSet.MAX_CANDIDATES + 1 }, () => ({ ...a.jwk, kid: undefined }))
    expect(await code(new LocalJWKSet({ keys: many as never }).getKeys(header()))).toBe('JWKS_MULTIPLE_KEYS')
  })

  test('a broken key among the candidates is skipped', async () => {
    const broken = { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'AAAA', kid: 'a' }
    expect((await new LocalJWKSet({ keys: [broken, a.jwk] as never }).getKeys(header('a'))).map((key) => key.kid)).toEqual(['a'])
    const error = await new LocalJWKSet({ keys: [broken] as never }).getKeys(header('a')).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'KEY_NOT_FOUND', cause: { code: 'KEY_INVALID' } })
  })

  test('JWT verifies through a local JWKS', async () => {
    const jwt = new JWT({ jwks: { keys: [a.jwk, b.jwk] as never } })
    expect(await jwt.algorithms()).not.toContain('HS256')
    const token = await new JWT({ keys: [b.signer] }).sign({ exp: 2 ** 40 })
    expect((await jwt.verify(token)).header.kid).toBe('b')
    // An HS256 token sent to a JWKS-only verifier stops at the allowlist.
    const hs256 = await new JWT({ secret: 's'.repeat(32) }).sign({ exp: 2 ** 40 })
    expect(await code(jwt.verify(hs256))).toBe('ALG_NOT_ALLOWED')
  })

  test('falls back to the JWKS when static keys do not verify', async () => {
    // Static key without `kid` + JWKS with the rotated key: the unknown `kid` resolves through the JWKS.
    const jwt = new JWT({ publicKey: a.jwk as never, algorithm: 'ES256', jwks: { keys: [b.jwk] as never } })
    expect((await jwt.verify(await new JWT({ keys: [b.signer] }).sign({ exp: 2 ** 40 }))).header.kid).toBe('b')
    expect((await jwt.verify(await new JWT({ keys: [a.signer] }).sign({ exp: 2 ** 40 }))).header.kid).toBe('a')
    // The `kid` of the JWKS with another signature: SIGNATURE_INVALID.
    const impostor = await new JWT({ privateKey: (await makeKey('b')).privateKey, algorithm: 'ES256', sign: { kid: 'b' } }).sign({ exp: 2 ** 40 })
    expect(await code(jwt.verify(impostor))).toBe('SIGNATURE_INVALID')
  })
})

describe('RemoteJWKSet', () => {
  function server(initial: unknown) {
    const state = {
      body: initial as unknown,
      status: 200,
      calls: 0,
      now: 0,
      headers: undefined as unknown,
      redirect: undefined as unknown,
      signal: undefined as AbortSignal | undefined,
      hang: false as false | 'fetch' | 'body'
    }
    const fetch = (async (_url: URL, init: { headers: unknown, signal: AbortSignal, redirect: string }) => {
      state.calls++
      state.headers = init.headers
      state.redirect = init.redirect
      state.signal = init.signal
      // Rejects only when the signal aborts: the result does not depend on a race with the clock.
      if (state.hang === 'fetch') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
      // A body that never ends: the timeout covers the read too.
      if (state.hang === 'body') return new Response(new ReadableStream({ start() {} }))
      if (state.body instanceof ReadableStream) return new Response(state.body, { status: state.status })
      return new Response(typeof state.body === 'string' ? state.body : JSON.stringify(state.body), { status: state.status })
    }) as unknown as typeof globalThis.fetch
    return { state, fetch, now: () => state.now }
  }

  test('fetches once for concurrent lookups and caches', async () => {
    const { state, fetch, now } = server({ keys: [a.jwk] })
    const set = new RemoteJWKSet('https://issuer.test/jwks', { fetch, now, headers: { 'x-api': '1' } })
    expect(set.fresh).toBe(false)
    const [k1, k2] = await Promise.all([set.getKey(header('a')), set.getKey(header('a'))])
    expect(k1).toBe(k2)
    expect(state.calls).toBe(1)
    expect(state.headers).toEqual({ accept: 'application/json', 'x-api': '1' })
    expect(state.redirect).toBe('error')
    expect(set.fresh).toBe(true)
    await set.getKey(header('a'))
    expect(state.calls).toBe(1)
    expect(set.url.href).toBe('https://issuer.test/jwks')
  })

  test('cooldown on unknown kid, then refetch finds the rotated key', async () => {
    const { state, fetch, now } = server({ keys: [a.jwk] })
    const set = new RemoteJWKSet(new URL('https://issuer.test/jwks'), { fetch, now, cooldown: 1000 })
    await set.getKey(header('a'))
    state.body = { keys: [a.jwk, b.jwk] }

    state.now = 500
    expect(await code(set.getKey(header('b')))).toBe('KEY_NOT_FOUND')
    expect(state.calls).toBe(1)

    state.now = 1500
    expect((await set.getKey(header('b'))).kid).toBe('b')
    expect(state.calls).toBe(2)

    // Still unknown after the new fetch: it does not loop.
    state.now = 3000
    expect(await code(set.getKey(header('c')))).toBe('KEY_NOT_FOUND')
    expect(state.calls).toBe(3)
    expect(await code(set.getKey(header()))).toBe('JWKS_MULTIPLE_KEYS')
  })

  test('stale cache refetches; failed refresh keeps the old keys', async () => {
    const { state, fetch, now } = server({ keys: [a.jwk] })
    const set = new RemoteJWKSet('https://issuer.test/jwks', { fetch, now, cacheMaxAge: 100, cooldown: 100 })
    await set.getKey(header('a'))
    state.now = 200
    expect(set.fresh).toBe(false)
    state.status = 500
    expect((await set.getKey(header('a'))).kid).toBe('a')
    expect(state.calls).toBe(2)
    state.status = 200
    state.now = 400
    await set.getKey(header('a'))
    expect(state.calls).toBe(3)
    expect(set.fresh).toBe(true)
  })

  test('failures map to JWKS_UNAVAILABLE', async () => {
    for (const [body, status] of [[{ keys: [] }, 503], ['{nope', 200], [{ keys: 'x' }, 200], [null, 200]] as const) {
      const { state, fetch, now } = server(body)
      state.status = status
      const set = new RemoteJWKSet('https://issuer.test/jwks', { fetch, now })
      expect(await code(set.getKey(header('a')))).toBe('JWKS_UNAVAILABLE')
    }
    const thrower = (async () => { throw new TypeError('network') }) as unknown as typeof fetch
    expect(await code(new RemoteJWKSet('https://issuer.test/jwks', { fetch: thrower }).reload())).toBe('JWKS_UNAVAILABLE')

    expect(await code(new RemoteJWKSet('https://issuer.test/jwks', { fetch: server({ keys: Array(3).fill(a.jwk) }).fetch, maxKeys: 2 }).reload())).toBe('JWKS_UNAVAILABLE')
  })

  test('the timeout aborts the request and also covers a body that never ends', async () => {
    for (const hang of ['fetch', 'body'] as const) {
      const { state, fetch } = server({ keys: [] })
      state.hang = hang
      // The fake fetch never settles by itself: only the timer can end the race,
      // so `timeout: 0` is deterministic.
      const error = await new RemoteJWKSet('https://issuer.test/jwks', { fetch, timeout: 0 }).reload()
        .then(() => { throw new Error('expected rejection') }, (e: unknown) => e as JWTError)
      expect(error).toBeInstanceOf(JWTError)
      expect(error.code).toBe('JWKS_UNAVAILABLE')
      expect(error.message).toBe('JWKS request timed out')
      expect(state.signal?.aborted).toBe(true)
    }
  })

  test('a declared Content-Length over maxBytes is refused before reading', async () => {
    let pulled = 0
    const body = new ReadableStream<Uint8Array>({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(8)) } })
    const fetch = (async () => new Response(body, { headers: { 'content-length': '999999' } })) as unknown as typeof globalThis.fetch
    expect(await code(new RemoteJWKSet('https://issuer.test/jwks', { fetch, maxBytes: 1024 }).reload())).toBe('JWKS_UNAVAILABLE')
    expect(pulled).toBeLessThan(2)
  })

  test('a non-OK response cancels its body and tolerates a failing cancel', async () => {
    for (const fail of [false, true]) {
      let cancelled = false
      const body = new ReadableStream<Uint8Array>({ pull() {}, cancel() { cancelled = true; if (fail) throw new Error('cancel failed') } })
      const fetch = (async () => new Response(body, { status: 500 })) as unknown as typeof globalThis.fetch
      expect(await code(new RemoteJWKSet('https://issuer.test/jwks', { fetch }).reload())).toBe('JWKS_UNAVAILABLE')
      await Promise.resolve()
      expect(cancelled).toBe(true)
    }
  })

  test('a failing cancel on an oversized body is swallowed (declared and streamed)', async () => {
    const failing = (chunk: number) => new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(chunk)) },
      cancel() { throw new Error('cancel failed') }
    })
    const declared = (async () => new Response(failing(8), { headers: { 'content-length': '999999' } })) as unknown as typeof globalThis.fetch
    const streamed = (async () => new Response(failing(4096))) as unknown as typeof globalThis.fetch
    for (const fetch of [declared, streamed]) {
      expect(await code(new RemoteJWKSet('https://issuer.test/jwks', { fetch, maxBytes: 1024 }).reload())).toBe('JWKS_UNAVAILABLE')
    }
    await Promise.resolve()
  })

  test('a non-JSON body says so', async () => {
    const { fetch } = server('{nope')
    const error = await new RemoteJWKSet('https://issuer.test/jwks', { fetch }).reload()
      .then(() => { throw new Error('expected rejection') }, (e: unknown) => e as JWTError)
    expect(error).toBeInstanceOf(JWTError)
    expect(error.message).toBe('The JWKS response is not valid JSON')
    expect(error.cause).toBeInstanceOf(SyntaxError)
  })

  test('bodies over maxBytes are rejected without buffering the rest', async () => {
    let pulled = 0
    const { state, fetch } = server(new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++
        controller.enqueue(new Uint8Array(1024).fill(0x20))
      }
    }))
    const set = new RemoteJWKSet('https://issuer.test/jwks', { fetch, maxBytes: 4096 })
    expect(await code(set.reload())).toBe('JWKS_UNAVAILABLE')
    expect(state.calls).toBe(1)
    expect(pulled).toBeLessThan(10)
    // Within the limit (JSON whitespace around it) it passes.
    const ok = server(` ${JSON.stringify({ keys: [a.jwk] })} `)
    expect((await new RemoteJWKSet('https://issuer.test/jwks', { fetch: ok.fetch, maxBytes: 4096 }).getKey(header('a'))).kid).toBe('a')
  })

  test('a JWKS that never loaded does not refetch on every request during an outage', async () => {
    const { state, fetch, now } = server({ keys: [a.jwk] })
    state.status = 500
    const set = new RemoteJWKSet('https://issuer.test/jwks', { fetch, now, cooldown: 1000 })
    for (let i = 0; i < 3; i++) expect(await code(set.getKey(header('a')))).toBe('JWKS_UNAVAILABLE')
    expect(state.calls).toBe(1)

    state.now = 1000
    state.status = 200
    expect((await set.getKey(header('a'))).kid).toBe('a')
    expect(state.calls).toBe(2)
  })

  test('stale keys stop being trusted after maxStale', async () => {
    const { state, fetch, now } = server({ keys: [a.jwk] })
    const set = new RemoteJWKSet('https://issuer.test/jwks', { fetch, now, cacheMaxAge: 100, cooldown: 10, maxStale: 2000 })
    await set.getKey(header('a'))
    state.status = 500

    // Expired but within `cacheMaxAge + maxStale`: the failure is swallowed and the old keys are used.
    state.now = 1100
    expect((await set.getKey(header('a'))).kid).toBe('a')
    // Within the cooldown of the failure: no new fetch.
    state.now = 1105
    expect((await set.getKey(header('a'))).kid).toBe('a')
    expect(state.calls).toBe(2)

    // Beyond `cacheMaxAge + maxStale` (2100): the old key is no longer valid.
    state.now = 2111
    expect(await code(set.getKey(header('a')))).toBe('JWKS_UNAVAILABLE')
    expect(state.calls).toBe(3)
    state.now = 2115
    expect(await code(set.getKey(header('a')))).toBe('JWKS_UNAVAILABLE')
    expect(state.calls).toBe(3)
    // O IdP volta: a busca seguinte (fora do cooldown) restaura o cache.
    state.status = 200
    state.now = 2200
    expect((await set.getKey(header('a'))).kid).toBe('a')
    expect(state.calls).toBe(4)
  })

  test('JWT with a jwks URL uses RemoteJWKSet with jwksOptions', async () => {
    const { state, fetch } = server({ keys: [a.jwk] })
    const jwt = new JWT({ jwks: 'https://issuer.test/jwks', jwksOptions: { fetch } })
    const token = await new JWT({ keys: [a.signer] }).sign({ exp: 2 ** 40 })
    expect((await jwt.verify(token)).payload.exp).toBe(2 ** 40)
    expect(state.calls).toBe(1)

    const set = new RemoteJWKSet('https://issuer.test/jwks', { fetch })
    expect((await new JWT({ jwks: set }).verify(token)).header.kid).toBe('a')
  })

  test('defaults use the global fetch and clock', () => {
    const set = new RemoteJWKSet('https://issuer.test/jwks')
    expect(set.fresh).toBe(false)
  })
})
