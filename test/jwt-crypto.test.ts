import { beforeAll, describe, expect, test } from 'bun:test'
import {
  JWT,
  JWTError,
  JWTKey,
  type JWTAlgorithmName
} from '../plugins/jwt/src/index'
import { Base64Url } from '../plugins/jwt/src/controllers/Base64Url'
import { JWTAlgorithm } from '../plugins/jwt/src/controllers/JWTAlgorithm'

type KeyPair = { privateKey: CryptoKey, publicKey: CryptoKey }

const RSA = { modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }
const GEN: Record<string, RsaHashedKeyGenParams | EcKeyGenParams | Algorithm> = {
  RS256: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', ...RSA },
  RS384: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-384', ...RSA },
  RS512: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-512', ...RSA },
  PS256: { name: 'RSA-PSS', hash: 'SHA-256', ...RSA },
  PS384: { name: 'RSA-PSS', hash: 'SHA-384', ...RSA },
  PS512: { name: 'RSA-PSS', hash: 'SHA-512', ...RSA },
  ES256: { name: 'ECDSA', namedCurve: 'P-256' },
  ES384: { name: 'ECDSA', namedCurve: 'P-384' },
  ES512: { name: 'ECDSA', namedCurve: 'P-521' },
  EdDSA: { name: 'Ed25519' }
}
type RsaHashedKeyGenParams = { name: string, hash: string, modulusLength: number, publicExponent: Uint8Array }
type EcKeyGenParams = { name: string, namedCurve: string }
type Algorithm = { name: string }

const pairs: Record<string, KeyPair> = {}
const pems: Record<string, { pub: string, priv: string }> = {}
const jwks: Record<string, { pub: JsonWebKey, priv: JsonWebKey }> = {}
type JsonWebKey = Record<string, unknown>

async function toPEM(key: CryptoKey): Promise<string> {
  const format = key.type === 'public' ? 'spki' : 'pkcs8'
  const label = key.type === 'public' ? 'PUBLIC' : 'PRIVATE'
  const body = Buffer.from(await crypto.subtle.exportKey(format, key)).toString('base64').replace(/(.{64})/g, '$1\n')
  return `-----BEGIN ${label} KEY-----\n${body}\n-----END ${label} KEY-----\n`
}

const code = async (promise: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof promise === 'function' ? promise() : promise)
  } catch (error) {
    expect(error).toBeInstanceOf(JWTError)
    return (error as JWTError).code
  }
  throw new Error('expected a JWTError')
}

beforeAll(async () => {
  for (const [alg, params] of Object.entries(GEN)) {
    const pair = await crypto.subtle.generateKey(params as never, true, ['sign', 'verify']) as KeyPair
    pairs[alg] = pair
    pems[alg] = { pub: await toPEM(pair.publicKey), priv: await toPEM(pair.privateKey) }
    jwks[alg] = {
      pub: await crypto.subtle.exportKey('jwk', pair.publicKey) as JsonWebKey,
      priv: await crypto.subtle.exportKey('jwk', pair.privateKey) as JsonWebKey
    }
  }
}, 30_000)

describe('Base64Url', () => {
  test('round-trips bytes and strings', () => {
    const bytes = new Uint8Array([0, 255, 254, 62, 63])
    expect(Base64Url.decode(Base64Url.encode(bytes))).toEqual(bytes)
    expect(Base64Url.encode('héllo')).toBe(Buffer.from('héllo').toString('base64url'))
    expect(Base64Url.decodeJSON<object>(Base64Url.encodeJSON({ a: [1, 'b'] }))).toEqual({ a: [1, 'b'] })
    expect(Base64Url.encode(new Uint8Array([1, 2, 3, 4]).subarray(1, 3))).toBe('AgM')
  })

  test('decode is strict', async () => {
    for (const input of ['', 'ab+c', 'ab/c', 'YQ==', 'a b', 'YR', 'Y']) {
      expect(await code(() => Base64Url.decode(input))).toBe('TOKEN_MALFORMED')
    }
    expect(await code(() => Base64Url.decode(1 as never))).toBe('TOKEN_MALFORMED')
  })

  test('decodeJSON rejects invalid UTF-8 and JSON', async () => {
    expect(await code(() => Base64Url.decodeJSON(Base64Url.encode(new Uint8Array([0xff, 0xfe]))))).toBe('TOKEN_MALFORMED')
    expect(await code(() => Base64Url.decodeJSON(Base64Url.encode('{nope')))).toBe('TOKEN_MALFORMED')
  })
})

describe('JWTAlgorithm', () => {
  test('table covers every algorithm', () => {
    expect(JWTAlgorithm.names).toHaveLength(14)
    for (const name of JWTAlgorithm.names) expect(JWTAlgorithm.get(name).name).toBe(name)
    expect(JWTAlgorithm.get('ES256').signatureLength).toBe(64)
    expect(JWTAlgorithm.get('ES384').signatureLength).toBe(96)
    expect(JWTAlgorithm.get('ES512').signatureLength).toBe(132)
    expect(JWTAlgorithm.get('EdDSA').signatureLength).toBe(64)
    expect(JWTAlgorithm.get('RS256').signatureLength).toBeUndefined()
    expect(JWTAlgorithm.get('HS384').family).toBe('HMAC')
    expect(JWTAlgorithm.get('PS384').family).toBe('PSS')
    expect(JWTAlgorithm.get('PS256').signParams).toEqual({ name: 'RSA-PSS', saltLength: 32 })
    expect(JWTAlgorithm.compatible('EdDSA', 'Ed25519')).toBe(true)
    expect(JWTAlgorithm.compatible('RS256', 'PS256')).toBe(false)
  })

  test('none, unknown and non-strings are unsupported', async () => {
    for (const alg of ['none', 'None', 'NONE', 'HS1', 'toString', 42, undefined]) {
      expect(await code(() => JWTAlgorithm.get(alg))).toBe('ALG_UNSUPPORTED')
    }
  })
})

describe('RFC test vectors', () => {
  test('RFC 7515 A.1 (HS256) signs byte-for-byte and verifies', async () => {
    const k = 'AyM1SysPpbyDfgZld3umj1qzKObwVMkoqQ-EstJQLr_T-1qS0gZH75aKtMN3Yj0iPS4hcgUuTwjAzZr1Z9CAow'
    const input = 'eyJ0eXAiOiJKV1QiLA0KICJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ'
    const key = await JWTKey.fromJWK({ kty: 'oct', k }, 'HS256')
    expect(Base64Url.encode(await key.sign(Base64Url.bytes(input)))).toBe('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')

    const jwt = new JWT({ keys: [key] })
    const { payload, header } = await jwt.verify(`${input}.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk`, { currentDate: () => new Date(1300819000 * 1000) })
    expect(header).toEqual({ typ: 'JWT', alg: 'HS256' })
    expect(payload).toEqual({ iss: 'joe', exp: 1300819380, 'http://example.com/is_root': true })
  })

  test('RFC 7515 A.3 (ES256) verifies', async () => {
    const jwk = {
      kty: 'EC',
      crv: 'P-256',
      x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
      y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0'
    }
    const token = 'eyJhbGciOiJFUzI1NiJ9.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ.DtEhU3ljbEg8L38VWAfUAqOyKAM6-Xx-F4GawxaepmXFCgfTjDxw5djxLa8ISlSApmWQxfKTUJqPP3-Kg6NU1Q'
    const jwt = new JWT({ publicKey: jwk, algorithm: 'ES256' })
    expect((await jwt.verify(token, { currentDate: () => new Date(1300819000 * 1000) })).payload.iss).toBe('joe')
  })

  test('RFC 8037 A.4 (Ed25519) signs byte-for-byte, also under the Ed25519 alias', async () => {
    const jwk = {
      kty: 'OKP',
      crv: 'Ed25519',
      d: 'nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A',
      x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo'
    }
    const input = 'eyJhbGciOiJFZERTQSJ9.RXhhbXBsZSBvZiBFZDI1NTE5IHNpZ25pbmc'
    const signature = 'hgyY0il_MGCjP0JzlnLWG1PPOt7-09PGcvMg3AIbQR6dWbhijcNR4ki4iylGjg5BhVsPt9g7sVvpAr_MuM0KAg'
    for (const alg of ['EdDSA', 'Ed25519'] as const) {
      const key = await JWTKey.fromJWK({ ...jwk, alg: 'EdDSA' }, alg)
      expect(Base64Url.encode(await key.sign(Base64Url.bytes(input)))).toBe(signature)
      expect(await key.verify(Base64Url.bytes(input), Base64Url.decode(signature))).toBe(true)
      expect(key.supports('Ed25519') && key.supports('EdDSA')).toBe(true)
    }
  })
})

describe('JWTKey round-trips', () => {
  test('every asymmetric algorithm signs and verifies via PEM, JWK and CryptoKey', async () => {
    const data = Base64Url.bytes('payload')
    for (const alg of Object.keys(GEN) as JWTAlgorithmName[]) {
      const fromPem = await JWTKey.fromPEM(pems[alg]!.priv, alg, { kid: 'k1' })
      expect(fromPem.kid).toBe('k1')
      expect(fromPem.canSign && fromPem.canVerify).toBe(true)
      const signature = await fromPem.sign(data)
      // RFC 7518 §3.4 / RFC 8037: raw R||S (64/96/132 bytes) and Ed25519 with 64 bytes, never DER.
      const expectedLength = JWTAlgorithm.get(alg).signatureLength
      if (expectedLength !== undefined) expect(signature.byteLength).toBe(expectedLength)

      const verifiers = [
        await JWTKey.fromPEM(pems[alg]!.pub, alg),
        await JWTKey.fromJWK({ ...jwks[alg]!.pub, alg, use: 'sig', key_ops: ['verify'], ext: true } as never, alg),
        await JWTKey.fromCryptoKey(pairs[alg]!.publicKey, alg),
        fromPem.toPublic(),
        await JWTKey.fromJWK(jwks[alg]!.priv as never, alg),
        await JWTKey.fromCryptoKey(pairs[alg]!.privateKey, alg)
      ]
      for (const verifier of verifiers) expect(await verifier.verify(data, signature)).toBe(true)
      expect(verifiers[0]!.canSign).toBe(false)
      expect(verifiers[0]!.verifyingKey!.type).toBe('public')
      expect(fromPem.signingKey!.type).toBe('private')
      expect(await verifiers[0]!.verify(Base64Url.bytes('other'), signature)).toBe(false)
    }
  }, 30_000)

  test('HMAC keys from strings, bytes, JWK and CryptoKey', async () => {
    const secret = 'x'.repeat(64)
    const data = Base64Url.bytes('data')
    const a = await JWTKey.import(secret, 'HS512')
    const b = await JWTKey.import(new TextEncoder().encode(secret), 'HS512')
    const c = await JWTKey.fromJWK({ kty: 'oct', k: Base64Url.encode(secret), alg: 'HS512' })
    const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign', 'verify'])
    const d = await JWTKey.import(raw, 'HS512')
    const signature = await a.sign(data)
    for (const key of [b, c, d, a.toPublic()]) expect(await key.verify(data, signature)).toBe(true)
    expect(a.toPublic().canSign).toBe(false)
    expect(await JWTKey.fromSecret(secret.slice(0, 32))).toBeInstanceOf(JWTKey)
  })

  test('import() dispatches PEM strings and JWKs', async () => {
    expect((await JWTKey.import(pems.ES256!.pub, 'ES256')).canVerify).toBe(true)
    expect((await JWTKey.import(jwks.ES256!.pub as never, 'ES256')).canSign).toBe(false)
  })

  test('a non-extractable private CryptoKey signs but cannot verify', async () => {
    const { privateKey } = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']) as KeyPair
    const key = await JWTKey.fromCryptoKey(privateKey, 'EdDSA')
    expect(key.canVerify).toBe(false)
    expect(await code(key.verify(new Uint8Array(), new Uint8Array(64)))).toBe('KEY_INVALID')
    expect(await code(() => key.toPublic())).toBe('KEY_INVALID')
  })

  test('verify returns false for wrong-length or garbage signatures', async () => {
    const key = await JWTKey.fromPEM(pems.ES256!.pub, 'ES256')
    expect(await key.verify(new Uint8Array(), new Uint8Array(70))).toBe(false)
    expect(await key.verify(new Uint8Array(), new Uint8Array(64))).toBe(false)
    const rsa = await JWTKey.fromPEM(pems.RS256!.pub, 'RS256')
    expect(await rsa.verify(new Uint8Array(), new Uint8Array(3))).toBe(false)
  })

  test('a DER-encoded ECDSA signature is rejected (only raw R||S is valid in JWS)', async () => {
    const jwt = new JWT({ publicKey: pems.ES256!.pub, algorithm: 'ES256' })
    const token = await new JWT({ privateKey: pems.ES256!.priv, algorithm: 'ES256' }).sign({ exp: 2 ** 40 })
    expect((await jwt.verify(token)).header.alg).toBe('ES256')

    const [h, p, s] = token.split('.') as [string, string, string]
    const raw = Base64Url.decode(s)
    const integer = (bytes: Uint8Array) => {
      let start = 0
      while (start < bytes.length - 1 && bytes[start] === 0) start++
      const trimmed = bytes.subarray(start)
      const padded = trimmed[0]! & 0x80 ? new Uint8Array([0, ...trimmed]) : trimmed
      return [0x02, padded.length, ...padded]
    }
    const body = [...integer(raw.subarray(0, 32)), ...integer(raw.subarray(32))]
    const der = new Uint8Array([0x30, body.length, ...body])
    expect(der.byteLength).toBeGreaterThanOrEqual(68)
    expect(der.byteLength).toBeLessThanOrEqual(72)
    expect(await code(jwt.verify(`${h}.${p}.${Base64Url.encode(der)}`))).toBe('SIGNATURE_INVALID')
  })

  test('a public key cannot sign', async () => {
    const key = await JWTKey.fromPEM(pems.RS256!.pub, 'RS256')
    expect(await code(key.sign(new Uint8Array()))).toBe('SIGNING_KEY_MISSING')
  })
})

describe('JWTKey rejects unsafe keys', () => {
  test('short or PEM-looking HMAC secrets', async () => {
    expect(await code(JWTKey.fromSecret('x'.repeat(31), 'HS256'))).toBe('KEY_TOO_SHORT')
    expect(await code(JWTKey.fromSecret('x'.repeat(47), 'HS384'))).toBe('KEY_TOO_SHORT')
    expect(await code(JWTKey.fromSecret(pems.RS256!.pub, 'HS256'))).toBe('KEY_INVALID')
    expect(await code(JWTKey.fromSecret('x'.repeat(64), 'RS256'))).toBe('KEY_ALG_MISMATCH')
    expect(await code(JWTKey.fromJWK({ kty: 'oct', k: Base64Url.encode('short') }, 'HS256'))).toBe('KEY_TOO_SHORT')
    expect(await code(JWTKey.fromJWK({ kty: 'oct' }, 'HS256'))).toBe('KEY_INVALID')
    expect(await code(JWTKey.fromJWK({ kty: 'oct', k: Base64Url.encode('x'.repeat(47)) }, 'HS384'))).toBe('KEY_TOO_SHORT')
    const raw = await crypto.subtle.importKey('raw', new Uint8Array(16), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
    expect(await code(JWTKey.fromCryptoKey(raw, 'HS256'))).toBe('KEY_TOO_SHORT')
  })

  test('CryptoKeys without the needed usages fail at import, not on every request', async () => {
    const hmac = (usages: ('sign' | 'verify')[]) => crypto.subtle.importKey('raw', new Uint8Array(32), { name: 'HMAC', hash: 'SHA-256' }, false, usages)
    expect(await code(JWTKey.fromCryptoKey(await hmac(['sign']), 'HS256'))).toBe('KEY_INVALID')
    expect(await code(JWTKey.fromCryptoKey(await hmac(['verify']), 'HS256'))).toBe('KEY_INVALID')
    const spki = await crypto.subtle.exportKey('spki', pairs.ES256!.publicKey)
    const noVerify = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, true, [])
    expect(await code(JWTKey.fromCryptoKey(noVerify, 'ES256'))).toBe('KEY_INVALID')
    expect(await code(new JWT({ publicKey: noVerify, algorithm: 'ES256' }).ready())).toBe('KEY_INVALID')
    expect(JWTKey.USAGES).toEqual({ secret: ['sign', 'verify'], public: ['verify'], private: ['sign'] })
  })

  test('RSA keys under 2048 bits', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign', 'verify']) as KeyPair
    expect(await code(JWTKey.fromPEM(await toPEM(pair.publicKey), 'RS256'))).toBe('KEY_TOO_SHORT')
  })

  test('key type and algorithm must match', async () => {
    expect(await code(JWTKey.fromPEM(pems.ES384!.pub, 'ES256'))).toBe('KEY_ALG_MISMATCH')
    expect(await code(JWTKey.fromPEM(pems.RS256!.pub, 'ES256'))).toBe('KEY_ALG_MISMATCH')
    expect(await code(JWTKey.fromPEM(pems.EdDSA!.pub, 'RS256'))).toBe('KEY_ALG_MISMATCH')
    expect(await code(JWTKey.fromPEM(pems.RS256!.pub, 'HS256'))).toBe('KEY_ALG_MISMATCH')
    expect(await code(JWTKey.fromJWK({ kty: 'oct', k: 'x' }, 'RS256'))).toBe('KEY_ALG_MISMATCH')
    expect(await code(JWTKey.fromJWK({ ...jwks.ES256!.pub, alg: 'ES384' } as never, 'ES256'))).toBe('KEY_ALG_MISMATCH')
    expect(await code(JWTKey.fromJWK({ ...jwks.ES256!.pub, crv: 'P-384' } as never, 'ES256'))).toBe('KEY_ALG_MISMATCH')
    expect(await code(JWTKey.fromCryptoKey(pairs.ES256!.publicKey, 'ES384'))).toBe('KEY_ALG_MISMATCH')
    expect(await code(JWTKey.fromCryptoKey(pairs.RS256!.publicKey, 'RS384'))).toBe('KEY_ALG_MISMATCH')
    expect(await code(JWTKey.fromCryptoKey(pairs.PS256!.publicKey, 'RS256'))).toBe('KEY_ALG_MISMATCH')
  })

  test('invalid PEM and JWK material', async () => {
    expect(await code(JWTKey.fromPEM('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----', 'RS256'))).toBe('KEY_INVALID')
    expect(await code(JWTKey.fromPEM('-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----', 'RS256'))).toBe('KEY_INVALID')
    // Correct RSA OID, but the DER is truncated.
    const truncated = pems.RS256!.pub.replace(/\n-----END/, '').slice(0, 120) + '\n-----END PUBLIC KEY-----'
    expect(await code(JWTKey.fromPEM(truncated, 'RS256'))).toBe('KEY_INVALID')
    expect(await code(JWTKey.fromJWK(null as never, 'RS256'))).toBe('KEY_INVALID')
    expect(await code(JWTKey.fromJWK({ kty: 'RSA' }))).toBe('KEY_INVALID')
    expect(await code(JWTKey.fromJWK({ kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'AAAA' }, 'ES256'))).toBe('KEY_INVALID')
    expect(await code(JWTKey.fromJWK({ kty: 'EC' } as never, 'ES256'))).toBe('KEY_ALG_MISMATCH')
    expect(await code(JWTKey.fromJWK({} as never, 'ES256'))).toBe('KEY_INVALID')
  })
})
