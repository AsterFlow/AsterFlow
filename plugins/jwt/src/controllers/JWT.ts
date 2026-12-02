import type { JsonWebKey } from '../types/webcrypto'
import type {
  JWTAlgorithmName,
  JWTHeaderParameters,
  JWTKeyInput,
  JWTOptions,
  JWTPayload,
  JWTRegisteredPayload,
  JWTSignOptions,
  JWTVerifyOptions
} from '../types/jwt'
import { Base64Url } from './Base64Url'
import { JWKSet, LocalJWKSet, RemoteJWKSet } from './JWKSet'
import { JWTAlgorithm } from './JWTAlgorithm'
import { JWTClaims } from './JWTClaims'
import { JWTDuration } from './JWTDuration'
import { JWTError } from './JWTError'
import { JWTHeader } from './JWTHeader'
import { JWTKey } from './JWTKey'
import type { JWTVerifyResult, KeyRing, VerifiedToken, VerifyPlan } from '../types/verify'
import { JWTErrorCodes } from './JWTErrorCodes'
import { VerifyCache } from './VerifyCache'

const C = JWTErrorCodes

/**
 * Signs and verifies compact JWS (RFC 7519/7515). Synchronous construction; the
 * keys are imported once, on the first operation or in `ready()`.
 */
export class JWT<Payload extends object = JWTRegisteredPayload> {
  static readonly DEFAULT_MAX_TOKEN_LENGTH = 8192
  static readonly #instances = new WeakMap<object, JWT>()

  readonly #options: JWTOptions
  readonly #jwks: JWKSet | undefined
  readonly #basePlan: VerifyPlan
  /** Route options are fixed: the merge with the defaults happens once per object. */
  readonly #plans = new WeakMap<JWTVerifyOptions, VerifyPlan>()
  #ring: Promise<KeyRing> | undefined
  /** Settled key ring: after the first load `verify()` skips the `await` on `#ring`. */
  #loaded: KeyRing | undefined
  /** Generation of the verify caches; `clearCache()` replaces it. */
  #epoch: object = {}

  constructor(options: JWTOptions = {}) {
    // Shallow copy: the plugin context gets other keys later (`derive`).
    this.#options = { ...options }
    const { jwks, jwksOptions } = this.#options
    this.#jwks = jwks === undefined
      ? undefined
      : jwks instanceof JWKSet
        ? jwks
        : typeof jwks === 'string' || jwks instanceof URL
          ? new RemoteJWKSet(jwks, jwksOptions)
          : new LocalJWKSet(jwks)
    this.#basePlan = JWT.#newPlan(this.#options.verify ?? {})
  }

  /** One instance per object (plugin context): `app.jwt`, `app.plugin(jwtPlugin).jwt` and the guard share it. */
  static for(context: JWTOptions): JWT {
    let instance = JWT.#instances.get(context)
    if (!instance) JWT.#instances.set(context, instance = new JWT(context))
    return instance
  }

  /** Decodes WITHOUT verifying the signature or the claims. Never use the result to authorize. */
  static decode<P extends object = JWTPayload>(token: string): JWTVerifyResult<P> {
    const parts = JWT.split(token, Infinity)
    return { header: JWTHeader.parse(parts[0]), payload: JWTClaims.parse(parts[1]) as P }
  }

  /** Algorithms accepted by `verify()` by default (allowlist tied to the imported keys). */
  async algorithms(): Promise<readonly JWTAlgorithmName[]> {
    return [...(await this.#keyRing()).algorithms] as JWTAlgorithmName[]
  }

  /** `true` if some imported key (or the JWKS) can verify. */
  async canVerify(): Promise<boolean> {
    return (await this.#keyRing()).canVerify
  }

  /** Imports every key; an invalid key rejects here (on the plugin `listen()`). */
  async ready(): Promise<this> {
    await this.#keyRing()
    return this
  }

  async sign(payload: Payload, options: JWTSignOptions = {}): Promise<string> {
    const { signer } = await this.#keyRing()
    if (!signer) throw new JWTError('No signing key is configured', C.SIGNING_KEY_MISSING)
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new JWTError('The payload must be a plain object', C.PAYLOAD_INVALID)
    }

    const opts = { ...this.#options.sign, ...options }
    const now = Math.floor((opts.currentDate?.() ?? new Date()).getTime() / 1000)
    const claims: JWTPayload = { iat: now, ...payload }
    if (opts.expiresIn !== undefined) claims.exp = now + JWTDuration.toSeconds(opts.expiresIn)
    if (opts.notBefore !== undefined) claims.nbf = now + JWTDuration.toSeconds(opts.notBefore)
    if (opts.issuer !== undefined) claims.iss = opts.issuer
    if (opts.audience !== undefined) claims.aud = opts.audience
    if (opts.subject !== undefined) claims.sub = opts.subject
    if (opts.jwtId !== undefined) claims.jti = opts.jwtId === true ? crypto.randomUUID() : opts.jwtId
    // A signed `exp: 'soon'` would only fail in `verify()`, in production: it fails here.
    try {
      JWTClaims.assertTypes(claims)
    } catch (cause) {
      throw new JWTError('The payload has a registered claim of the wrong type', C.PAYLOAD_INVALID, { cause })
    }

    // Same rule as `verify()` on this instance: a token it would always reject is never issued.
    const missing = JWTClaims.missing(claims, this.#basePlan.options)
    if (missing !== undefined) {
      throw new JWTError(
        missing === 'exp'
          ? 'The token has no expiration and verify() would reject it: set `expiresIn` (in `sign` or in the call), or `verify: { requiredClaims: [] }` to allow tokens that never expire'
          : `The token has no "${missing}" claim and verify() on this instance requires it`,
        C.PAYLOAD_INVALID
      )
    }

    const kid = opts.kid ?? signer.kid
    const header = { ...opts.header, alg: signer.alg, typ: opts.typ ?? 'JWT', ...(kid === undefined ? {} : { kid }) }

    let input: string
    try {
      input = `${Base64Url.encodeJSON(header)}.${Base64Url.encodeJSON(claims)}`
    } catch (cause) {
      throw new JWTError('The payload is not JSON serializable', C.PAYLOAD_INVALID, { cause })
    }
    const signature = await signer.sign(Base64Url.bytes(input))
    return `${input}.${Base64Url.encode(signature)}`
  }

  /**
   * Verifies signature, header and claims; throws `JWTError` with the exact reason.
   * With `verify.cache` set, a token that already passed is served from a bounded
   * per-options cache: `exp`/`nbf`/`maxAge`/claims and `isRevoked` are re-checked on
   * every hit; only the signature, header and parsing are skipped. Each call returns
   * its own copy of the claims. A token verified by a JWKS is checked again as soon as
   * the set is refreshed, so withdrawing a key has the same effect with and without the cache.
   */
  async verify(token: string, options?: JWTVerifyOptions): Promise<JWTVerifyResult<Payload>> {
    const plan = this.#plan(options)
    const opts = plan.options
    const cached = plan.cache?.get(token, this.#isTrusted)
    if (cached) return await this.#accept(plan, cached, token) as JWTVerifyResult<Payload>

    const [encodedHeader, encodedPayload, encodedSignature] = JWT.split(token, opts.maxTokenLength ?? JWT.DEFAULT_MAX_TOKEN_LENGTH)
    const ring = this.#loaded ?? await this.#keyRing()
    const header = JWTHeader.parse(encodedHeader)
    JWTHeader.validate(header, { algorithms: plan.algorithms ?? ring.algorithms, typ: opts.typ, crit: opts.crit })
    const signature = Base64Url.decode(encodedSignature)
    // Signing input = the token without `.signature` (the length was checked by `split`).
    const input = token.slice(0, encodedHeader.length + encodedPayload.length + 1)
    // Both are read before verifying: a refresh or `clearCache()` in the meantime makes the entry useless, never stale.
    const epoch = this.#epoch
    const revision = this.#jwks?.revision
    const origin = await this.#verifySignature(ring, header, input, signature)

    // The payload is only interpreted after the signature checks out.
    const result: JWTVerifyResult<JWTPayload> = { payload: JWTClaims.parse(encodedPayload), header }
    const entry = origin === 'static' ? { result, epoch } : revision ? { result, epoch, revision } : undefined
    return await this.#accept(plan, result, token, entry) as JWTVerifyResult<Payload>
  }

  /**
   * Time window, claims and revocation of a signature-checked result; a token that
   * fails leaves the plan cache. `entry` is stored (as a copy) before `isRevoked` can
   * change the claims, and only once the time window and the claims pass.
   */
  async #accept(plan: VerifyPlan, result: JWTVerifyResult<JWTPayload>, token: string, entry?: VerifiedToken): Promise<JWTVerifyResult<JWTPayload>> {
    const opts = plan.options
    const { payload, header } = result
    try {
      JWTClaims.validate(payload, opts, (opts.currentDate?.() ?? new Date()).getTime() / 1000)
      if (entry) plan.cache?.set(token, entry)
      if (opts.isRevoked && await opts.isRevoked(payload, header)) throw new JWTError('The token was revoked', C.TOKEN_REVOKED)
    } catch (error) {
      plan.cache?.delete(token)
      throw error
    }
    return result
  }

  /**
   * Forgets every token kept by `verify.cache` (all routes included), for example after
   * revoking sessions in bulk. The next `verify()` of each token checks the signature again.
   */
  clearCache(): void {
    this.#epoch = {}
  }

  /** Whether a cached token still relies on the current keys. */
  readonly #isTrusted = ({ epoch, revision }: VerifiedToken): boolean => epoch === this.#epoch && (revision === undefined || revision === this.#jwks?.revision)

  private static split(token: string, maxLength: number): [string, string, string] {
    if (typeof token !== 'string') throw new JWTError('The token must be a string', C.TOKEN_MALFORMED)
    if (token.length > maxLength) throw new JWTError('The token is too long', C.TOKEN_MALFORMED)
    const parts = token.split('.')
    // 5 parts = JWE (not supported); RFC 7519 §7.2.
    if (parts.length !== 3) throw new JWTError('A JWS must have three segments', C.TOKEN_MALFORMED)
    return parts as [string, string, string]
  }

  #plan(options: JWTVerifyOptions | undefined): VerifyPlan {
    if (options === undefined) return this.#basePlan
    let plan = this.#plans.get(options)
    if (!plan) {
      plan = JWT.#newPlan({ ...this.#options.verify, ...options })
      if (options.algorithms) plan.algorithms = new Set(options.algorithms)
      this.#plans.set(options, plan)
    }
    return plan
  }

  /** Plan for merged options; `cache` (max entries) > 0 enables the bounded verify cache. */
  static #newPlan(options: JWTVerifyOptions): VerifyPlan {
    const max = options.cache ?? 0
    if (!Number.isSafeInteger(max) || max < 0) throw new JWTError('verify.cache must be a non-negative integer', C.PAYLOAD_INVALID)
    return max > 0 ? { options, cache: new VerifyCache(max) } : { options }
  }

  /**
   * Static keys first: exact `kid`, otherwise those without a `kid` (secret
   * rotation). If none matches and there is a JWKS, tries the JWKS ones (rotation at the IdP).
   * Only keys of the same `alg` take part, and HMAC never comes from the JWKS (which is public).
   * Resolves to the origin of the key that matched; throws when none does.
   */
  async #verifySignature(ring: KeyRing, header: JWTHeaderParameters, input: string, signature: Uint8Array): Promise<'static' | 'jwks'> {
    const kid = typeof header.kid === 'string' ? header.kid : undefined
    let exact: JWTKey | undefined
    if (kid !== undefined) {
      for (const key of ring.keys) {
        if (key.kid === kid && key.canVerify && key.supports(header.alg)) {
          exact = key
          break
        }
      }
    }
    let data: Uint8Array | undefined
    let tried = 0
    for (const key of ring.keys) {
      if (exact ? key !== exact : !(key.canVerify && key.supports(header.alg) && (key.kid === undefined || kid === undefined))) continue
      tried++
      const sync = key.verifySync(input, signature)
      if (sync === true) return 'static'
      if (sync === undefined && await key.verify(data ??= Base64Url.bytes(input), signature)) return 'static'
    }

    if (this.#jwks && JWTAlgorithm.get(header.alg).family !== 'HMAC') {
      const remote = await this.#jwks.getKeys(header)
      data ??= Base64Url.bytes(input)
      for (const key of remote) {
        if (await key.verify(data, signature)) return 'jwks'
      }
      throw new JWTError('Invalid signature', C.SIGNATURE_INVALID)
    }
    if (tried === 0) throw new JWTError('No key matches the token', C.KEY_NOT_FOUND)
    throw new JWTError('Invalid signature', C.SIGNATURE_INVALID)
  }

  #keyRing(): Promise<KeyRing> {
    this.#ring ??= this.#loadKeys().then((ring) => this.#loaded = ring)
    return this.#ring
  }

  /** Imports the keys and derives, once, the signer, the allowlist and `canVerify`. */
  async #loadKeys(): Promise<KeyRing> {
    const { secret, privateKey, publicKey, algorithm, verify } = this.#options
    // `sign.kid` names the signing key only: an old secret or public key kept for rotation must not take its name.
    const kid = this.#options.sign?.kid
    const hmac = algorithm !== undefined && JWTAlgorithm.get(algorithm).family === 'HMAC'
    const keys: JWTKey[] = []

    if (secret !== undefined) {
      // `{ secret, algorithm: 'RS256' }` without a key pair is a mistake: it does not silently become HS256.
      if (algorithm !== undefined && !hmac && privateKey === undefined && publicKey === undefined) {
        throw new JWTError(`A secret cannot be used with ${algorithm}`, C.KEY_ALG_MISMATCH)
      }
      const signs = algorithm === undefined || hmac
      keys.push(await JWTKey.fromSecret(secret, hmac ? algorithm : 'HS256', { kid: signs ? kid : undefined }))
    }
    if (privateKey !== undefined) {
      const signs = !keys.some((key) => key.canSign && (algorithm === undefined || key.supports(algorithm)))
      keys.push(await JWTKey.import(privateKey, JWT.keyAlgorithm(privateKey, algorithm), { kid: signs ? kid : undefined }))
    }
    if (publicKey !== undefined) keys.push(await JWTKey.import(publicKey, JWT.keyAlgorithm(publicKey, algorithm)))
    keys.push(...this.#options.keys ?? [])

    const signers = keys.filter((key) => key.canSign)
    const signer = algorithm === undefined ? signers[0] : signers.find((key) => key.supports(algorithm))
    if (algorithm !== undefined && signers.length > 0 && !signer) {
      throw new JWTError(`No signing key is bound to ${algorithm}`, C.KEY_ALG_MISMATCH)
    }

    const verifiers = keys.filter((key) => key.canVerify)
    const algorithms = new Set<string>(verify?.algorithms)
    if (!verify?.algorithms) {
      for (const name of JWTAlgorithm.names) {
        const family = JWTAlgorithm.get(name).family
        if (verifiers.some((key) => key.supports(name)) || (this.#jwks && family !== 'HMAC')) algorithms.add(name)
      }
    }
    return { keys, signer, algorithms, canVerify: verifiers.length > 0 || this.#jwks !== undefined }
  }

  /** `alg` of an asymmetric key: the config `algorithm` or the JWK `alg`. */
  private static keyAlgorithm(input: JWTKeyInput, algorithm: JWTAlgorithmName | undefined): JWTAlgorithmName {
    const alg = algorithm ?? JWT.jwkAlgorithm(input)
    if (alg === undefined) throw new JWTError('Set `algorithm` to use privateKey/publicKey', C.KEY_INVALID)
    return alg
  }

  /** `alg` declared by a JWK (other formats carry no algorithm). */
  private static jwkAlgorithm(input: JWTKeyInput): JWTAlgorithmName | undefined {
    if (typeof input !== 'object' || input instanceof Uint8Array || input instanceof CryptoKey) return undefined
    return (input as JsonWebKey).alg as JWTAlgorithmName | undefined
  }
}
