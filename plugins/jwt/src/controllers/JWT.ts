import {
  createLocalJWKSet,
  createRemoteJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  errors,
  exportJWK,
  importJWK,
  importPKCS8,
  importSPKI,
  jwtVerify,
  SignJWT,
  type CryptoKey,
  type JWK,
  type JWTVerifyGetKey
} from 'jose'
import type {
  JWTAlgorithmName,
  JWTDurationInput,
  JWTHeaderParameters,
  JWTKeyInput,
  JWTOptions,
  JWTPayload,
  JWTRegisteredPayload,
  JWTSignOptions,
  JWTVerifyOptions
} from '../types/jwt'
import type { JWTErrorCode } from '../types/error'
import type { JWTVerifyResult, KeyRing } from '../types/verify'
import { JWTError } from './JWTError'
import { JWTErrorCodes } from './JWTErrorCodes'

const C = JWTErrorCodes
const HMAC = new Set<string>(['HS256', 'HS384', 'HS512'])
const ASYMMETRIC: readonly JWTAlgorithmName[] = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA', 'Ed25519']
/** RFC 7518 §3.2: an HMAC key must be at least as long as the hash output. */
const MIN_SECRET: Record<string, number> = { HS256: 32, HS384: 48, HS512: 64 }
/** JWK members that only a private or symmetric key has. */
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'] as const

/**
 * Signs and verifies compact JWS with `jose`. Construction is synchronous; the keys
 * are imported once, on the first operation or in `ready()`.
 */
export class JWT<Payload extends object = JWTRegisteredPayload> {
  static readonly DEFAULT_MAX_TOKEN_LENGTH = 8192
  static readonly #instances = new WeakMap<object, JWT>()

  readonly #options: JWTOptions
  readonly #jwks: JWTVerifyGetKey | undefined
  #ring: Promise<KeyRing> | undefined

  constructor(options: JWTOptions = {}) {
    // Shallow copy: the plugin context gets other keys later (`derive`).
    this.#options = { ...options }
    const { jwks, jwksOptions } = this.#options
    this.#jwks = jwks === undefined
      ? undefined
      : typeof jwks === 'function'
        ? jwks
        : typeof jwks === 'string' || jwks instanceof URL
          ? createRemoteJWKSet(new URL(jwks), jwksOptions)
          : createLocalJWKSet({ keys: jwks.keys.map(JWT.#publicJWK).filter((key): key is JWK => key !== undefined) })
  }

  /** One instance per object (plugin context): `app.jwt`, `app.plugin(jwtPlugin).jwt` and the guard share it. */
  static for(context: JWTOptions): JWT {
    let instance = JWT.#instances.get(context)
    if (!instance) JWT.#instances.set(context, instance = new JWT(context))
    return instance
  }

  /** Decodes WITHOUT verifying the signature or the claims. Never use the result to authorize. */
  static decode<P extends object = JWTPayload>(token: string): JWTVerifyResult<P> {
    try {
      return { header: decodeProtectedHeader(token) as JWTHeaderParameters, payload: decodeJwt(token) as P }
    } catch (cause) {
      throw new JWTError('The token is malformed', C.TOKEN_MALFORMED, { cause })
    }
  }

  /** Algorithms accepted by `verify()` by default (allowlist tied to the configured keys). */
  async algorithms(): Promise<readonly JWTAlgorithmName[]> {
    return (await this.#keyRing()).algorithms
  }

  /** `true` if a configured key (or the JWKS) can verify. */
  async canVerify(): Promise<boolean> {
    const ring = await this.#keyRing()
    return ring.secret !== undefined || ring.publicKey !== undefined || this.#jwks !== undefined
  }

  /** Imports every key; an invalid key rejects here (on the plugin `listen()`). */
  async ready(): Promise<this> {
    await this.#keyRing()
    return this
  }

  async sign(payload: Payload, options: JWTSignOptions = {}): Promise<string> {
    const ring = await this.#keyRing()
    const key = ring.signer === undefined ? undefined : HMAC.has(ring.signer) ? ring.secret : ring.privateKey
    if (!key) throw new JWTError('No signing key is configured', C.SIGNING_KEY_MISSING)
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new JWTError('The payload must be a plain object', C.PAYLOAD_INVALID)
    }

    const opts = { ...this.#options.sign, ...options }
    const claims: JWTPayload = { ...payload as JWTPayload }
    if (opts.issuer !== undefined) claims.iss = opts.issuer
    if (opts.audience !== undefined) claims.aud = opts.audience
    if (opts.subject !== undefined) claims.sub = opts.subject
    if (opts.jwtId !== undefined) claims.jti = opts.jwtId === true ? crypto.randomUUID() : opts.jwtId
    JWT.#assertTypes(claims)

    // Same rule as `verify()` on this instance: a token it would always reject is never issued.
    const set = (claim: string) => claims[claim] !== undefined || (claim === 'exp' && opts.expiresIn !== undefined) || (claim === 'nbf' && opts.notBefore !== undefined) || claim === 'iat'
    const missing = (this.#options.verify?.requiredClaims ?? ['exp']).find((claim) => !set(claim))
    if (missing !== undefined) {
      throw new JWTError(
        missing === 'exp'
          ? 'The token has no expiration and verify() would reject it: set `expiresIn` (in `sign` or in the call), or `verify: { requiredClaims: [] }` to allow tokens that never expire'
          : `The token has no "${missing}" claim and verify() on this instance requires it`,
        C.PAYLOAD_INVALID
      )
    }

    const kid = opts.kid
    try {
      // Relative durations and registered times are computed by jose.
      const jwt = new SignJWT(claims)
        .setProtectedHeader({ ...opts.header, alg: ring.signer!, typ: opts.typ ?? 'JWT', ...(kid === undefined ? {} : { kid }) })
      if (claims.iat === undefined) jwt.setIssuedAt()
      if (opts.expiresIn !== undefined) jwt.setExpirationTime(JWT.#relative(opts.expiresIn))
      if (opts.notBefore !== undefined) jwt.setNotBefore(JWT.#relative(opts.notBefore))
      return await jwt.sign(key)
    } catch (cause) {
      throw new JWTError('The payload could not be signed', C.PAYLOAD_INVALID, { cause })
    }
  }

  /** Verifies signature, header and claims with `jose`; throws `JWTError` with the exact reason. */
  async verify(token: string, options?: JWTVerifyOptions): Promise<JWTVerifyResult<Payload>> {
    const opts = options === undefined ? this.#options.verify ?? {} : { ...this.#options.verify, ...options }
    if (typeof token !== 'string') throw new JWTError('The token must be a string', C.TOKEN_MALFORMED)
    if (token.length > (opts.maxTokenLength ?? JWT.DEFAULT_MAX_TOKEN_LENGTH)) throw new JWTError('The token is too long', C.TOKEN_MALFORMED)

    const ring = await this.#keyRing()
    const now = opts.currentDate?.()
    const verifyOptions = {
      algorithms: [...opts.algorithms ?? ring.algorithms],
      issuer: opts.issuer as string | string[] | undefined,
      audience: opts.audience as string | string[] | undefined,
      subject: opts.subject,
      typ: opts.typ,
      maxTokenAge: opts.maxAge,
      clockTolerance: opts.clockTolerance,
      requiredClaims: [...opts.requiredClaims ?? ['exp']],
      crit: opts.crit as Record<string, boolean> | undefined,
      currentDate: now
    }

    let result
    try {
      result = await jwtVerify(token, this.#getKey(ring), verifyOptions)
    } catch (error) {
      throw JWT.#map(error)
    }

    const payload = result.payload as JWTPayload
    const header = result.protectedHeader as JWTHeaderParameters
    // RFC 8725 §3.9: without a configured audience, a token issued for another service is refused.
    if (opts.audience === undefined && opts.strictAudience !== false && payload.aud !== undefined) {
      throw new JWTError('The token has an audience and none is configured', C.CLAIM_INVALID)
    }
    if (opts.isRevoked && await opts.isRevoked(payload, header)) throw new JWTError('The token was revoked', C.TOKEN_REVOKED)
    return { payload: payload as Payload, header }
  }

  /** HMAC with the secret, otherwise the static public key, otherwise the JWKS (HMAC never comes from the JWKS). */
  #getKey(ring: KeyRing): JWTVerifyGetKey {
    return (header, token) => {
      if (HMAC.has(header.alg ?? '')) {
        if (!ring.secret) throw new JWTError('No key matches the token', C.KEY_NOT_FOUND)
        return ring.secret
      }
      if (ring.publicKey && (!this.#jwks || header.kid === undefined || header.kid === ring.kid)) return ring.publicKey
      if (this.#jwks) return this.#jwks(header, token)
      throw new JWTError('No key matches the token', C.KEY_NOT_FOUND)
    }
  }

  #keyRing(): Promise<KeyRing> {
    return this.#ring ??= this.#loadKeys()
  }

  /** Imports the keys once and derives the signing algorithm and the allowlist. */
  async #loadKeys(): Promise<KeyRing> {
    const { secret, privateKey, publicKey, algorithm, verify, sign } = this.#options
    const hmac = algorithm !== undefined && HMAC.has(algorithm)
    if (secret !== undefined && algorithm !== undefined && !hmac && privateKey === undefined && publicKey === undefined) {
      throw new JWTError(`A secret cannot be used with ${algorithm}`, C.KEY_ALG_MISMATCH)
    }
    const ring: KeyRing = { algorithms: [], kid: sign?.kid }

    if (secret !== undefined) {
      // Next to a key pair with another `algorithm`, the secret only verifies HS256 tokens.
      const alg = hmac ? algorithm : 'HS256'
      const bytes = typeof secret === 'string' ? new TextEncoder().encode(secret) : secret.slice()
      if (bytes.byteLength < MIN_SECRET[alg]!) throw new JWTError(`${alg} needs a secret of at least ${MIN_SECRET[alg]} bytes`, C.KEY_TOO_SHORT)
      ring.secret = bytes
      if (algorithm === undefined || hmac) ring.signer = alg
      ring.algorithms.push(alg)
    }
    if (privateKey !== undefined || publicKey !== undefined) {
      const alg = algorithm ?? JWT.#jwkAlgorithm(privateKey ?? publicKey!)
      if (alg === undefined) throw new JWTError('Set `algorithm` to use privateKey/publicKey', C.KEY_INVALID)
      if (HMAC.has(alg)) throw new JWTError(`${alg} needs a secret, not a key pair`, C.KEY_ALG_MISMATCH)
      try {
        if (privateKey !== undefined) {
          const key = await JWT.#import(privateKey, alg, true)
          ring.privateKey ??= key
          ring.signer ??= alg
          if (publicKey === undefined) ring.publicKey = await JWT.#publicOf(key, privateKey, alg)
        }
        if (publicKey !== undefined) ring.publicKey = await JWT.#import(publicKey, alg, false)
      } catch (cause) {
        if (cause instanceof JWTError) throw cause
        throw new JWTError(`The key is not a valid ${alg} key`, C.KEY_INVALID, { cause })
      }
      ring.algorithms.push(alg)
    }
    if (algorithm !== undefined && ring.signer !== undefined && ring.signer !== algorithm) {
      throw new JWTError(`No signing key is bound to ${algorithm}`, C.KEY_ALG_MISMATCH)
    }
    if (this.#jwks) for (const alg of ASYMMETRIC) if (!ring.algorithms.includes(alg)) ring.algorithms.push(alg)
    if (verify?.algorithms) ring.algorithms = [...verify.algorithms]
    return ring
  }

  /** PEM (PKCS8 / SPKI), JWK or `CryptoKey`. */
  static async #import(input: JWTKeyInput, alg: JWTAlgorithmName, isPrivate: boolean): Promise<CryptoKey> {
    if (typeof input === 'string') {
      return isPrivate ? importPKCS8(input, alg, { extractable: true }) : importSPKI(input, alg)
    }
    if (JWT.#isCryptoKey(input)) {
      if (input.type !== (isPrivate ? 'private' : 'public')) throw new JWTError(`Expected a ${isPrivate ? 'private' : 'public'} key`, C.KEY_INVALID)
      return input
    }
    if (!isPrivate && JWT.#publicJWK(input) === undefined) throw new JWTError('A public key must not carry private members', C.KEY_INVALID)
    const key = await importJWK({ ...input, ext: true }, alg)
    if (key instanceof Uint8Array) throw new JWTError('Expected an asymmetric key', C.KEY_INVALID)
    return key
  }

  /** Public half of a private key, so `privateKey` alone also verifies. */
  static async #publicOf(key: CryptoKey, input: JWTKeyInput, alg: JWTAlgorithmName): Promise<CryptoKey | undefined> {
    const jwk = typeof input === 'object' && !JWT.#isCryptoKey(input) ? input : key.extractable ? await exportJWK(key) : undefined
    if (!jwk) return undefined
    const pub = { ...jwk }
    for (const member of PRIVATE_MEMBERS) delete pub[member]
    delete pub.key_ops
    return await importJWK(pub, alg) as CryptoKey
  }

  /** JWKS entries keep only public keys: `oct` and anything with a private member are dropped. */
  static #publicJWK(jwk: JWK): JWK | undefined {
    if (jwk.kty === 'oct' || PRIVATE_MEMBERS.some((member) => jwk[member] !== undefined)) return undefined
    return jwk
  }

  static #isCryptoKey(input: unknown): input is CryptoKey {
    return typeof input === 'object' && input !== null && 'algorithm' in input && 'type' in input && 'usages' in input
  }

  static #jwkAlgorithm(input: JWTKeyInput): JWTAlgorithmName | undefined {
    if (typeof input !== 'object' || JWT.#isCryptoKey(input)) return undefined
    return input.alg as JWTAlgorithmName | undefined
  }

  /** Seconds from now (`900`) or a jose duration (`'15m'`, `'1 hour'`, `'7 days'`). */
  static #relative(input: JWTDurationInput): string {
    if (typeof input === 'number') {
      if (!Number.isFinite(input) || input < 0) throw new JWTError(`Invalid duration: ${input}`, C.PAYLOAD_INVALID)
      return `${input}s`
    }
    return input
  }

  /** A signed `exp: 'soon'` would only fail in `verify()`, in production: it fails here. */
  static #assertTypes(claims: JWTPayload): void {
    const numeric = ['exp', 'nbf', 'iat'].every((claim) => claims[claim] === undefined || (typeof claims[claim] === 'number' && Number.isFinite(claims[claim])))
    const strings = ['iss', 'sub', 'jti'].every((claim) => claims[claim] === undefined || typeof claims[claim] === 'string')
    const aud = claims.aud === undefined || typeof claims.aud === 'string' || (Array.isArray(claims.aud) && claims.aud.every((value) => typeof value === 'string'))
    if (!numeric || !strings || !aud) throw new JWTError('The payload has a registered claim of the wrong type', C.PAYLOAD_INVALID)
  }

  /** `jose` error -> `JWTError` with the exact internal code. */
  static #map(error: unknown): JWTError {
    if (error instanceof JWTError) return error
    let code: JWTErrorCode = C.INTERNAL
    if (error instanceof errors.JWTExpired) code = error.claim === 'iat' ? C.TOKEN_TOO_OLD : C.TOKEN_EXPIRED
    else if (error instanceof errors.JWTClaimValidationFailed) {
      code = error.claim === 'typ'
        ? C.TYP_INVALID
        : error.reason === 'missing'
          ? C.CLAIM_MISSING
          : error.claim === 'nbf'
            ? C.TOKEN_NOT_YET_VALID
            : error.claim === 'iat' && error.reason === 'check_failed' ? C.TOKEN_TOO_OLD : C.CLAIM_INVALID
    } else if (error instanceof errors.JWSSignatureVerificationFailed) code = C.SIGNATURE_INVALID
    else if (error instanceof errors.JOSEAlgNotAllowed) code = C.ALG_NOT_ALLOWED
    else if (error instanceof errors.JWKSNoMatchingKey) code = C.KEY_NOT_FOUND
    else if (error instanceof errors.JWKSMultipleMatchingKeys) code = C.JWKS_MULTIPLE_KEYS
    else if (error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid) code = C.JWKS_UNAVAILABLE
    else if (error instanceof errors.JOSENotSupported) code = /Extension/.test(error.message) ? C.CRIT_UNSUPPORTED : C.ALG_UNSUPPORTED
    else if (error instanceof errors.JWSInvalid || error instanceof errors.JWTInvalid) code = C.TOKEN_MALFORMED
    // A remote JWKS that answers with a bad status or cannot be reached (network error).
    else if (error instanceof errors.JOSEError) code = /JSON Web Key Set/.test(error.message) ? C.JWKS_UNAVAILABLE : C.TOKEN_MALFORMED
    else if (error instanceof TypeError || (error as { name?: string })?.name === 'AbortError') code = C.JWKS_UNAVAILABLE
    return new JWTError(error instanceof Error ? error.message : 'Verification failed', code, { cause: error })
  }
}
