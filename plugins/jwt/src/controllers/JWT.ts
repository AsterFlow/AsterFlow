import { createPublicKey, KeyObject } from 'node:crypto'
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  decodeJwt,
  errors,
  decodeProtectedHeader,
  importJWK,
  importPKCS8,
  importSPKI,
  jwtVerify,
  SignJWT,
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
import type { JWTVerifyResult, KeyRing } from '../types/verify'
import { JWTError } from './JWTError'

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
          : createLocalJWKSet(jwks)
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
      throw new JWTError('The token is malformed', 'TOKEN_INVALID', { cause })
    }
  }

  /**
   * Algorithms accepted by `verify()` by default (allowlist tied to the configured keys);
   * `undefined` with a JWKS, where `jose` accepts what each key allows (never HMAC).
   */
  async algorithms(): Promise<readonly JWTAlgorithmName[] | undefined> {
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
    const key = ring.signer === undefined ? undefined : hmac(ring.signer) ? ring.secret : ring.privateKey
    if (!key) throw new JWTError('No signing key is configured', 'SIGNING_KEY_MISSING')
    const opts = { ...this.#options.sign, ...options }
    const { iss = opts.issuer, aud = opts.audience, sub = opts.subject, jti = opts.jwtId === true ? crypto.randomUUID() : opts.jwtId, exp, nbf, iat, ...rest } = payload as JWTPayload

    // Same rule as `verify()` on this instance: a token it would always reject is never issued.
    const claims: Record<string, unknown> = { ...rest, iss, aud, sub, jti, exp: exp ?? opts.expiresIn, nbf: nbf ?? opts.notBefore, iat: true }
    const missing = (this.#options.verify?.requiredClaims ?? ['exp']).find((claim) => claims[claim] === undefined)
    if (missing !== undefined) {
      throw new JWTError(
        missing === 'exp'
          ? 'The token has no expiration and verify() would reject it: set `expiresIn` (in `sign` or in the call), or `verify: { requiredClaims: [] }` to allow tokens that never expire'
          : `The token has no "${missing}" claim and verify() on this instance requires it`,
        'PAYLOAD_INVALID'
      )
    }

    try {
      // The setters check the registered claim types; durations and times are computed by jose.
      const jwt = new SignJWT(rest).setProtectedHeader({ ...opts.header, alg: ring.signer!, typ: opts.typ ?? 'JWT', ...(opts.kid === undefined ? {} : { kid: opts.kid }) })
      if (iss !== undefined) jwt.setIssuer(iss)
      if (aud !== undefined) jwt.setAudience(aud as string | string[])
      if (sub !== undefined) jwt.setSubject(sub)
      if (jti !== undefined) jwt.setJti(jti)
      jwt.setIssuedAt(iat as number | undefined)
      const expires = exp ?? relative(opts.expiresIn)
      if (expires !== undefined) jwt.setExpirationTime(expires as number | string)
      const before = nbf ?? relative(opts.notBefore)
      if (before !== undefined) jwt.setNotBefore(before as number | string)
      return await jwt.sign(key)
    } catch (cause) {
      throw new JWTError('The payload could not be signed', 'PAYLOAD_INVALID', { cause })
    }
  }

  /** Verifies signature, header and claims with `jose`; throws `JWTError` with the exact reason. */
  async verify(token: string, options?: JWTVerifyOptions): Promise<JWTVerifyResult<Payload>> {
    const opts = options === undefined ? this.#options.verify ?? {} : { ...this.#options.verify, ...options }
    if (typeof token !== 'string') throw new JWTError('The token must be a string', 'TOKEN_INVALID')
    if (token.length > (opts.maxTokenLength ?? JWT.DEFAULT_MAX_TOKEN_LENGTH)) throw new JWTError('The token is too long', 'TOKEN_INVALID')

    const ring = await this.#keyRing()
    const now = opts.currentDate?.()
    const verifyOptions = {
      algorithms: opts.algorithms ? [...opts.algorithms] : ring.algorithms && [...ring.algorithms],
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
      // Outside the JWKS, a non-`jose` failure is a key that does not fit its use (e.g. a private key in `publicKey`).
      throw JWTError.from(error, 'KEY_INVALID')
    }

    const payload = result.payload as JWTPayload
    const header = result.protectedHeader as JWTHeaderParameters
    // RFC 8725 §3.9: without a configured audience, a token issued for another service is refused.
    if (opts.audience === undefined && opts.strictAudience !== false && payload.aud !== undefined) {
      throw new JWTError('The token has an audience and none is configured', 'TOKEN_INVALID')
    }
    if (opts.isRevoked && await opts.isRevoked(payload, header)) throw new JWTError('The token was revoked', 'TOKEN_INVALID')
    return { payload: payload as Payload, header }
  }

  /** HMAC with the secret, otherwise the static public key, otherwise the JWKS (HMAC never comes from the JWKS). */
  #getKey(ring: KeyRing): JWTVerifyGetKey {
    return (header, token) => {
      if (hmac(header.alg ?? '')) {
        if (!ring.secret) throw new JWTError('No key matches the token', 'TOKEN_INVALID')
        return ring.secret
      }
      if (ring.publicKey && (!this.#jwks || header.kid === undefined || header.kid === ring.kid)) return ring.publicKey
      // An outage: a fetch failure (`TypeError`/`AbortError`), or a non-200 answer, which jose throws as a plain `JOSEError`.
      if (this.#jwks) {
        return (async () => this.#jwks!(header, token))().catch((error: unknown) => {
          throw error instanceof errors.JOSEError && error.code === errors.JOSEError.code ? new JWTError(error.message, 'JWKS_UNAVAILABLE', { cause: error }) : JWTError.from(error, 'JWKS_UNAVAILABLE')
        })
      }
      throw new JWTError('No key matches the token', 'TOKEN_INVALID')
    }
  }

  #keyRing(): Promise<KeyRing> {
    return this.#ring ??= this.#loadKeys()
  }

  /** Imports the keys once and derives the signing algorithm and the allowlist. */
  async #loadKeys(): Promise<KeyRing> {
    const { secret, privateKey, publicKey, algorithm, verify, sign } = this.#options
    const algorithms: JWTAlgorithmName[] = []
    const ring: KeyRing = { kid: sign?.kid }
    if (secret !== undefined) {
      // Next to a key pair with another `algorithm`, the secret only verifies HS256 tokens.
      const alg = algorithm !== undefined && hmac(algorithm) ? algorithm : 'HS256'
      const bytes = typeof secret === 'string' ? new TextEncoder().encode(secret) : secret.slice()
      // RFC 7518 §3.2 (jose does not check it): the key is at least as long as the hash output.
      if (bytes.byteLength * 8 < Number(alg.slice(2))) throw new JWTError(`${alg} needs a secret of at least ${Number(alg.slice(2)) / 8} bytes`, 'KEY_INVALID')
      ring.secret = bytes
      if (algorithm === undefined || algorithm === alg) ring.signer = alg
      algorithms.push(alg)
    }
    if (privateKey !== undefined || publicKey !== undefined) {
      const input = privateKey ?? publicKey!
      const alg = algorithm ?? (typeof input === 'string' || input instanceof CryptoKey ? undefined : (input as JWK).alg as JWTAlgorithmName | undefined)
      if (alg === undefined) throw new JWTError('Set `algorithm` to use privateKey/publicKey', 'KEY_INVALID')
      try {
        if (privateKey !== undefined) {
          ring.privateKey = await JWT.#import(privateKey, alg, 'private')
          ring.signer ??= alg
          // Public half, so `privateKey` alone also verifies (a non-extractable `CryptoKey` only signs).
          if (publicKey === undefined && ring.privateKey.extractable) {
            ring.publicKey = await importSPKI(createPublicKey(KeyObject.from(ring.privateKey)).export({ type: 'spki', format: 'pem' }) as string, alg)
          }
        }
        if (publicKey !== undefined) ring.publicKey = await JWT.#import(publicKey, alg, 'public')
      } catch (cause) {
        throw cause instanceof JWTError ? cause : new JWTError(`The key is not a valid ${alg} key`, 'KEY_INVALID', { cause })
      }
      algorithms.push(alg)
    }
    if (algorithm !== undefined && !algorithms.includes(algorithm)) throw new JWTError(`No key is bound to ${algorithm}`, 'KEY_INVALID')
    // With a JWKS, `jose` matches the algorithm to each key; HMAC only ever uses `secret` (`#getKey`).
    ring.algorithms = verify?.algorithms ? [...verify.algorithms] : this.#jwks ? undefined : algorithms
    return ring
  }

  /** PEM (PKCS8 / SPKI), JWK or `CryptoKey`; `jose` checks the key against `alg` when it signs or verifies. */
  static async #import(input: JWTKeyInput, alg: JWTAlgorithmName, type: 'private' | 'public'): Promise<CryptoKey> {
    if (typeof input !== 'string') return input instanceof CryptoKey ? input : await importJWK({ ...input, ext: true }, alg) as CryptoKey
    return type === 'private' ? importPKCS8(input, alg, { extractable: true }) : importSPKI(input, alg)
  }
}

function hmac(alg: string): boolean {
  return alg.startsWith('HS')
}

/** Seconds from now (`900`) or a jose duration (`'15m'`, `'1 hour'`, `'7 days'`). */
function relative(input: JWTDurationInput | undefined): string | undefined {
  return typeof input === 'number' ? `${input}s` : input
}
