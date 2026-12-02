import { createHmac, createSecretKey, timingSafeEqual, type KeyObject } from 'node:crypto'
import type { EcKeyAlgorithm, EcKeyImportParams, HmacKeyAlgorithm, JsonWebKey, KeyType, KeyUsage, RsaHashedImportParams, RsaHashedKeyAlgorithm } from '../types/webcrypto'
import type { JWTAlgorithmName, JWTKeyInput } from '../types/jwt'
import { JWTAlgorithm } from './JWTAlgorithm'
import { JWTError } from './JWTError'
import type { AlgorithmSpec, JWTHashName } from '../types/algorithm'
import type { JWTKeyOptions, KeyKind } from '../types/key'
import { JWTErrorCodes } from './JWTErrorCodes'

const C = JWTErrorCodes
const PUBLIC_MEMBERS = ['kty', 'n', 'e', 'crv', 'x', 'y'] as const
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'] as const
/** `node:crypto` digest name of each JWS hash (sync HMAC path). */
const NODE_HASH: Readonly<Record<JWTHashName, string>> = { 'SHA-256': 'sha256', 'SHA-384': 'sha384', 'SHA-512': 'sha512' }

/** OIDs (DER) that identify the key type inside an SPKI/PKCS8. */
const OIDS: readonly [bytes: number[], kind: KeyKind][] = [
  [[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01], { kty: 'RSA' }],
  [[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0a], { kty: 'RSA' }],
  [[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07], { kty: 'EC', curve: 'P-256' }],
  [[0x2b, 0x81, 0x04, 0x00, 0x22], { kty: 'EC', curve: 'P-384' }],
  [[0x2b, 0x81, 0x04, 0x00, 0x23], { kty: 'EC', curve: 'P-521' }],
  [[0x06, 0x03, 0x2b, 0x65, 0x70], { kty: 'OKP', curve: 'Ed25519' }]
]

/**
 * Key bound to ONE algorithm (RFC 8725 §3.1): HMAC is never verified with an
 * asymmetric key, a PEM never becomes an HMAC secret and the curve/size are
 * checked on import. Private keys keep the derived public key to verify.
 */
export class JWTKey {
  /** `usages` required per `CryptoKey` type (the secret signs and verifies). */
  static readonly USAGES: Readonly<Record<KeyType, readonly KeyUsage[]>> = { secret: ['sign', 'verify'], public: ['verify'], private: ['sign'] }

  readonly alg: JWTAlgorithmName
  /** Stored spec: `sign()`/`verify()` do not query the table on every call. */
  readonly #spec: AlgorithmSpec
  /**
   * HMAC secret, when its bytes are known (`fromSecret`, `fromJWK` oct). Enables the
   * synchronous `node:crypto` path, which skips the WebCrypto promise round trip; never
   * exposed. `undefined` for opaque `CryptoKey`s and asymmetric keys.
   *
   * A `KeyObject`, not raw bytes: given bytes, Node's `createHmac` builds a new key
   * object on every call, which costs several times the HMAC itself.
   */
  readonly #secret: KeyObject | undefined

  private constructor(
    spec: AlgorithmSpec,
    readonly kid: string | undefined,
    readonly signingKey: CryptoKey | undefined,
    readonly verifyingKey: CryptoKey | undefined,
    secret?: KeyObject
  ) {
    this.#spec = spec
    this.alg = spec.name
    this.#secret = secret
  }

  get canSign(): boolean {
    return this.signingKey !== undefined
  }

  get canVerify(): boolean {
    return this.verifyingKey !== undefined
  }

  /** HMAC secret (UTF-8 string or bytes) with at least the hash size. */
  static async fromSecret(secret: string | Uint8Array, alg: JWTAlgorithmName = 'HS256', options: JWTKeyOptions = {}): Promise<JWTKey> {
    const spec = JWTAlgorithm.get(alg)
    if (spec.family !== 'HMAC') throw new JWTError(`A secret cannot be used with ${alg}`, C.KEY_ALG_MISMATCH)
    if (typeof secret === 'string' && secret.trimStart().startsWith('-----BEGIN')) {
      throw new JWTError('A PEM key cannot be used as an HMAC secret', C.KEY_INVALID)
    }
    const bytes = typeof secret === 'string' ? new TextEncoder().encode(secret) : secret
    if (bytes.byteLength < spec.minKeyBytes!) {
      throw new JWTError(`${alg} needs a secret of at least ${spec.minKeyBytes} bytes`, C.KEY_TOO_SHORT)
    }
    // Copied before the `await`: a caller that wipes its buffer right after the call must not
    // leave the sync path verifying with a zeroed (known) key.
    const secretKey = createSecretKey(bytes)
    const key = await crypto.subtle.importKey('raw', bytes, spec.importParams, false, ['sign', 'verify'])
    return new JWTKey(spec, options.kid, key, key, secretKey)
  }

  /** SPKI (`PUBLIC KEY`) or PKCS8 (`PRIVATE KEY`) PEM. */
  static async fromPEM(pem: string, alg: JWTAlgorithmName, options: JWTKeyOptions = {}): Promise<JWTKey> {
    const spec = JWTAlgorithm.get(alg)
    if (spec.family === 'HMAC') throw new JWTError(`A PEM key cannot be used with ${alg}`, C.KEY_ALG_MISMATCH)

    const match = /^-----BEGIN (PUBLIC|PRIVATE) KEY-----([A-Za-z0-9+/=\s]+)-----END \1 KEY-----$/.exec(pem.trim())
    if (!match) throw new JWTError('Expected a PEM "PUBLIC KEY" (SPKI) or "PRIVATE KEY" (PKCS8)', C.KEY_INVALID)
    const der = new Uint8Array(Buffer.from(match[2]!.replace(/\s+/g, ''), 'base64'))
    JWTKey.assertKind(JWTKey.detect(der), spec)

    try {
      if (match[1] === 'PUBLIC') {
        const verify = await crypto.subtle.importKey('spki', der, spec.importParams, false, ['verify'])
        return JWTKey.checked(spec, options.kid, undefined, verify)
      }
      // Extractable import only to derive the public key; the stored one is not extractable.
      const extractable = await crypto.subtle.importKey('pkcs8', der, spec.importParams, true, ['sign'])
      const publicJwk = JWTKey.pick(await crypto.subtle.exportKey('jwk', extractable), PUBLIC_MEMBERS)
      const sign = await crypto.subtle.importKey('pkcs8', der, spec.importParams, false, ['sign'])
      const verify = await crypto.subtle.importKey('jwk', publicJwk, spec.importParams, false, ['verify'])
      return JWTKey.checked(spec, options.kid, sign, verify)
    } catch (cause) {
      throw JWTKey.wrap(cause)
    }
  }

  /** JWK (RFC 7517); `alg` comes from the argument or from the JWK itself and must match `kty`/`crv`. */
  static async fromJWK(jwk: JsonWebKey & { kid?: string }, alg?: JWTAlgorithmName, options: JWTKeyOptions = {}): Promise<JWTKey> {
    if (typeof jwk !== 'object' || jwk === null) throw new JWTError('JWK must be an object', C.KEY_INVALID)
    const resolved = alg ?? jwk.alg
    if (resolved === undefined) throw new JWTError('The JWK has no "alg"; pass the algorithm explicitly', C.KEY_INVALID)
    if (alg !== undefined && jwk.alg !== undefined && !JWTAlgorithm.compatible(alg, jwk.alg)) {
      throw new JWTError(`The JWK is bound to ${jwk.alg}, not ${alg}`, C.KEY_ALG_MISMATCH)
    }
    const spec = JWTAlgorithm.get(resolved)
    JWTKey.assertKind({ kty: (jwk.kty ?? 'unknown') as KeyKind['kty'], curve: jwk.crv }, spec)

    const kid = options.kid ?? jwk.kid
    // WebCrypto checks `alg`/`use`/`key_ops`/`ext` against the requested parameters: only the key members pass.
    const publicJwk = JWTKey.pick(jwk, PUBLIC_MEMBERS)
    try {
      if (spec.family === 'HMAC') {
        // The minimum size is checked in `checked()` through the `length` of the imported key.
        // Both imports read the same snapshot, even if the caller changes `jwk` meanwhile.
        const secretJwk = JWTKey.pick(jwk, ['kty', 'k'])
        const key = await crypto.subtle.importKey('jwk', secretJwk, spec.importParams, false, ['sign', 'verify'])
        // WebCrypto already validated `k` as base64url, so the raw bytes are well defined.
        return JWTKey.checked(spec, kid, key, key, createSecretKey(secretJwk.k!, 'base64url'))
      }
      const verify = await crypto.subtle.importKey('jwk', publicJwk, spec.importParams, false, ['verify'])
      if (jwk.d === undefined) return JWTKey.checked(spec, kid, undefined, verify)
      const privateJwk = JWTKey.pick(jwk, [...PUBLIC_MEMBERS, ...PRIVATE_MEMBERS])
      const sign = await crypto.subtle.importKey('jwk', privateJwk, spec.importParams, false, ['sign'])
      return JWTKey.checked(spec, kid, sign, verify)
    } catch (cause) {
      throw JWTKey.wrap(cause)
    }
  }

  /**
   * Already imported `CryptoKey`; an extractable private key gets the derived public key.
   * The `usages` are checked here: without them WebCrypto would throw on every
   * request and the error would become a misleading `SIGNATURE_INVALID`.
   */
  static async fromCryptoKey(key: CryptoKey, alg: JWTAlgorithmName, options: JWTKeyOptions = {}): Promise<JWTKey> {
    const spec = JWTAlgorithm.get(alg)
    const needed = JWTKey.USAGES[key.type]
    if (!needed.every((usage) => key.usages.includes(usage))) {
      throw new JWTError(`A ${key.type} CryptoKey needs the usages: ${needed.join(', ')}`, C.KEY_INVALID)
    }
    const algorithm = key.algorithm as Partial<RsaHashedKeyAlgorithm & EcKeyAlgorithm>
    const expected = spec.importParams as Partial<RsaHashedImportParams & EcKeyImportParams> & { name: string }
    if (
      algorithm.name !== expected.name ||
      (spec.hash !== undefined && spec.family !== 'ECDSA' && algorithm.hash?.name !== spec.hash) ||
      (spec.family === 'ECDSA' && algorithm.namedCurve !== spec.curve)
    ) {
      throw new JWTError(`The CryptoKey (${algorithm.name}) cannot be used with ${alg}`, C.KEY_ALG_MISMATCH)
    }

    if (key.type === 'secret') return JWTKey.checked(spec, options.kid, key, key)
    if (key.type === 'public') return JWTKey.checked(spec, options.kid, undefined, key)
    let verify: CryptoKey | undefined
    if (key.extractable) {
      const publicJwk = JWTKey.pick(await crypto.subtle.exportKey('jwk', key), PUBLIC_MEMBERS)
      verify = await crypto.subtle.importKey('jwk', publicJwk, spec.importParams, false, ['verify'])
    }
    return JWTKey.checked(spec, options.kid, key, verify)
  }

  /** Dispatch by input type: `CryptoKey`, bytes (secret), string (PEM or secret) or JWK. */
  static import(input: JWTKeyInput, alg: JWTAlgorithmName, options: JWTKeyOptions = {}): Promise<JWTKey> {
    if (input instanceof CryptoKey) return JWTKey.fromCryptoKey(input, alg, options)
    if (input instanceof Uint8Array) return JWTKey.fromSecret(input, alg, options)
    if (typeof input === 'string') {
      return input.trimStart().startsWith('-----BEGIN') ? JWTKey.fromPEM(input, alg, options) : JWTKey.fromSecret(input, alg, options)
    }
    return JWTKey.fromJWK(input, alg, options)
  }

  /** Verify-only version (without the signing key). */
  toPublic(): JWTKey {
    if (!this.verifyingKey) throw new JWTError('This key has no public counterpart', C.KEY_INVALID)
    // A secret has no public half: an HMAC "public" key still verifies with the same secret.
    return new JWTKey(this.#spec, this.kid, undefined, this.verifyingKey, this.#secret)
  }

  /** `true` when the token `alg` is the one of this key (or the EdDSA/Ed25519 alias). */
  supports(alg: unknown): boolean {
    return typeof alg === 'string' && JWTAlgorithm.compatible(this.alg, alg)
  }

  async sign(data: Uint8Array): Promise<Uint8Array> {
    if (!this.signingKey) throw new JWTError('This key cannot sign', C.SIGNING_KEY_MISSING)
    if (this.#secret) return this.#hmac(data)
    const signature = await crypto.subtle.sign(this.#spec.signParams, this.signingKey, data)
    return new Uint8Array(signature)
  }

  /** Constant-time verification (WebCrypto); a wrong-size or invalid signature returns `false`. */
  async verify(data: Uint8Array, signature: Uint8Array): Promise<boolean> {
    if (!this.verifyingKey) throw new JWTError('This key cannot verify', C.KEY_INVALID)
    const spec = this.#spec
    if (spec.signatureLength !== undefined && signature.byteLength !== spec.signatureLength) return false
    try {
      return await crypto.subtle.verify(spec.signParams, this.verifyingKey, signature, data)
    } catch {
      return false
    }
  }

  /**
   * Synchronous verification when the key allows it (HMAC with a known secret):
   * `node:crypto` HMAC plus `timingSafeEqual` (constant time; only the length,
   * which is public, short-circuits). Returns `undefined` when there is no sync
   * path (asymmetric or opaque `CryptoKey`): the caller then uses `verify()`.
   *
   * @param data Signing input; a string is hashed as UTF-8 (JWS input is ASCII).
   */
  verifySync(data: Uint8Array | string, signature: Uint8Array): boolean | undefined {
    if (!this.#secret) return undefined
    const expected = this.#hmac(data)
    return expected.byteLength === signature.byteLength && timingSafeEqual(expected, signature)
  }

  /** HMAC of `data` with the private secret (only called when `#secret` is set). */
  #hmac(data: Uint8Array | string): Buffer {
    return createHmac(NODE_HASH[this.#spec.hash!], this.#secret!).update(data).digest()
  }

  /** Key type by the AlgorithmIdentifier OID (first bytes of the DER). */
  private static detect(der: Uint8Array): KeyKind {
    const head = der.subarray(0, 48)
    for (const [oid, kind] of OIDS) {
      if (JWTKey.indexOf(head, oid) !== -1) return kind
    }
    return { kty: 'unknown' }
  }

  private static indexOf(haystack: Uint8Array, needle: number[]): number {
    outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
      for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer
      return i
    }
    return -1
  }

  private static assertKind(kind: KeyKind, spec: AlgorithmSpec): void {
    if (kind.kty === 'unknown') throw new JWTError('Unsupported or unrecognised key type', C.KEY_INVALID)
    if (kind.kty !== spec.kty || (spec.curve !== undefined && kind.curve !== spec.curve)) {
      throw new JWTError(`A ${kind.curve ?? kind.kty} key cannot be used with ${spec.name}`, C.KEY_ALG_MISMATCH)
    }
  }

  /** Minimum entropy (RFC 8725 §3.5): HMAC >= hash and RSA >= 2048 bits. */
  private static checked(spec: AlgorithmSpec, kid: string | undefined, sign: CryptoKey | undefined, verify: CryptoKey | undefined, secret?: KeyObject): JWTKey {
    const algorithm = (sign ?? verify)!.algorithm as Partial<HmacKeyAlgorithm & RsaHashedKeyAlgorithm>
    if (spec.minKeyBytes !== undefined && algorithm.length! < spec.minKeyBytes * 8) {
      throw new JWTError(`${spec.name} needs a key of at least ${spec.minKeyBytes} bytes`, C.KEY_TOO_SHORT)
    }
    if (spec.minModulusBits !== undefined && algorithm.modulusLength! < spec.minModulusBits) {
      throw new JWTError(`${spec.name} needs an RSA key of at least ${spec.minModulusBits} bits`, C.KEY_TOO_SHORT)
    }
    return new JWTKey(spec, kid, sign, verify, secret)
  }

  private static pick(jwk: JsonWebKey, members: readonly string[]): JsonWebKey {
    const out: Record<string, unknown> = {}
    for (const member of members) {
      if (Object.hasOwn(jwk, member)) out[member] = (jwk as Record<string, unknown>)[member]
    }
    return out as JsonWebKey
  }

  private static wrap(cause: unknown): JWTError {
    return cause instanceof JWTError ? cause : new JWTError('Invalid key material', C.KEY_INVALID, { cause })
  }
}
