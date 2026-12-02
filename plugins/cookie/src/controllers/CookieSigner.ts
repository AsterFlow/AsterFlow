import { createHmac, createSecretKey, timingSafeEqual, type KeyObject } from 'node:crypto'
import type { CookieSignerOptions, CookieSignOptions, UnsignResult } from '../types/cookie'
import type { SignerKeys } from '../types/cookieSigner'
import { CookieError } from './CookieError'
import { CookieSerializer } from './CookieSerializer'

/** Size of an HMAC-SHA256 in unpadded base64url. */
const SIGNATURE_LENGTH = 43
/** Label of the key derived for values with an expiration (MAC domain separation). */
const EXPIRING_LABEL = 'asterflow.cookie.expiring'
/** Maximum number of memoized `unsign` results per signer. */
const UNSIGN_CACHE_SIZE = 1024
/** Embedded expiration: Unix seconds in base36. */
const STAMP = /^[0-9a-z]{1,11}$/

/**
 * Cookie signing with HMAC-SHA256: `value.base64url(hmac(secret, "name=value"))`.
 *
 * - The MAC covers the name: a signed value cannot be moved to another cookie.
 *   The name must be an RFC 7230 token (`CookieSerializer.NAME`, without `=`), so
 *   `name=value` is unambiguous: `sign` throws `INVALID_NAME` and `unsign` returns `undefined`.
 * - The signed expiration is capped at `CookieSerializer.MAX_AGE` (400 days), the same
 *   as the browser limit, so the time under the MAC never exceeds the `Max-Age` sent.
 * - Rotation: `secrets[0]` signs; every secret verifies, in order.
 * - Constant-time comparison (`timingSafeEqual`, after checking the length).
 * - `sign(..., { maxAge })` (or `{ expiresAt }`) embeds the expiration under the MAC (`value.expiresAt.mac`,
 *   with its own derived key, so the two formats are never confused);
 *   without `maxAge` the signer only guarantees integrity, and the consumer must enforce the
 *   session expiration.
 * - Successful `unsign` results are memoized per signer (bounded, FIFO; failures are never
 *   cached). The secrets are immutable per instance, so rotating them means a new signer and
 *   a fresh cache; expiring values are re-checked against the clock on every hit.
 */
export class CookieSigner {
  /** Minimum size of a secret in UTF-8 bytes (256 bits, the size of the hash output). */
  static readonly MIN_SECRET_BYTES = 32

  // Private: `JSON.stringify`, `util.inspect` and loggers never see the secrets (OWASP Secrets Management).
  readonly #secrets: readonly string[]
  readonly #keys: readonly SignerKeys[]
  readonly #unsigned = new Map<string, UnsignResult>()

  /**
   * @param secrets - `[0]` signs, all verify.
   * @throws {CookieError} `SECRET_MISSING` (empty list), `INVALID_SECRET` (empty or not a string) or
   * `SECRET_TOO_SHORT` (under `MIN_SECRET_BYTES`, unless `allowWeakSecrets`).
   */
  constructor(secrets: string | readonly string[], { allowWeakSecrets = false }: CookieSignerOptions = {}) {
    const list = typeof secrets === 'string' ? [secrets] : [...secrets]
    if (list.length === 0) throw new CookieError('At least one cookie secret is required', 'SECRET_MISSING')
    if (list.some((secret) => typeof secret !== 'string' || secret.length === 0)) {
      throw new CookieError('Cookie secrets must be non-empty strings', 'INVALID_SECRET')
    }
    // One signed cookie is enough to brute-force a short secret offline.
    if (!allowWeakSecrets && list.some(CookieSigner.#isWeak)) {
      throw new CookieError(
        `Secrets must have at least ${CookieSigner.MIN_SECRET_BYTES} bytes; generate one with \`openssl rand -base64 32\`, or set \`allowWeakSecrets: true\` for local use`,
        'SECRET_TOO_SHORT'
      )
    }
    this.#secrets = Object.freeze(list)
    // Keys built once: each sign/unsign reuses the KeyObject instead of converting the secret again.
    this.#keys = list.map((secret) => ({
      plain: createSecretKey(Buffer.from(secret)),
      expiring: createSecretKey(createHmac('sha256', secret).update(EXPIRING_LABEL).digest())
    }))
  }

  /** Number of secrets (the primary signs, all verify). */
  get size(): number {
    return this.#secrets.length
  }

  /** `true` if some secret is shorter than `MIN_SECRET_BYTES` bytes (only possible with `allowWeakSecrets`). */
  get hasWeakSecret(): boolean {
    return this.#secrets.some(CookieSigner.#isWeak)
  }

  static #isWeak(this: void, secret: string): boolean {
    return Buffer.byteLength(secret) < CookieSigner.MIN_SECRET_BYTES
  }

  /** Metadata only: `JSON.stringify(signer)` never includes the secrets. */
  toJSON(): { secrets: number } {
    return { secrets: this.size }
  }

  /** `util.inspect`/`console.log` (Node and Bun) show the signer without the secrets. */
  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return `CookieSigner { secrets: ${this.size} [redacted] }`
  }

  sign(name: string, value: string, options?: CookieSignOptions): string {
    if (!CookieSigner.#validName(name)) throw new CookieError(`Invalid cookie name: ${JSON.stringify(name)}`, 'INVALID_NAME')
    if (typeof value !== 'string') throw new CookieError('Cookie value must be a string', 'INVALID_VALUE')
    const keys = this.#keys[0]!
    const stamp = CookieSigner.#stamp(options)
    if (stamp === undefined) return `${value}.${CookieSigner.#mac(keys.plain, name, value)}`
    const payload = `${value}.${stamp.toString(36)}`
    return `${payload}.${CookieSigner.#mac(keys.expiring, name, payload)}`
  }

  /** Frozen result if the signature matches some secret (and has not expired); `undefined` otherwise. */
  unsign(name: string, signed: string): UnsignResult | undefined {
    if (!CookieSigner.#validName(name) || typeof signed !== 'string') return undefined
    // `=` never appears in a valid name, so `name=signed` is an unambiguous key.
    const key = `${name}=${signed}`
    const cache = this.#unsigned
    const hit = cache.get(key)
    if (hit !== undefined) {
      if (hit.expiresAt === undefined || hit.expiresAt.getTime() > Date.now()) return hit
      cache.delete(key)
      return undefined
    }
    const result = this.#unsign(name, signed)
    if (result !== undefined) {
      if (cache.size >= UNSIGN_CACHE_SIZE) cache.delete(cache.keys().next().value!)
      cache.set(key, result)
    }
    return result
  }

  #unsign(name: string, signed: string): UnsignResult | undefined {
    const dot = signed.lastIndexOf('.')
    if (dot === -1) return undefined
    const payload = signed.slice(0, dot)
    const given = Buffer.from(signed.slice(dot + 1))
    if (given.length !== SIGNATURE_LENGTH) return undefined

    const stampAt = payload.lastIndexOf('.')
    const stamp = payload.slice(stampAt + 1)
    const expiring = stampAt !== -1 && STAMP.test(stamp)

    for (const [index, keys] of this.#keys.entries()) {
      if (CookieSigner.#equal(CookieSigner.#mac(keys.plain, name, payload), given)) {
        return Object.freeze({ value: payload, rotated: index > 0 })
      }
      if (expiring && CookieSigner.#equal(CookieSigner.#mac(keys.expiring, name, payload), given)) {
        const expiresAt = Number.parseInt(stamp, 36) * 1000
        // Stamps outside the `Date` range (e.g. signed before the 400-day cap) are never valid.
        return expiresAt > Date.now() && Number.isFinite(new Date(expiresAt).getTime())
          ? Object.freeze({ value: payload.slice(0, stampAt), rotated: index > 0, expiresAt: new Date(expiresAt) })
          : undefined
      }
    }
    return undefined
  }

  /** `unsign` shortcut that returns only the value. */
  verify(name: string, signed: string): string | undefined {
    return this.unsign(name, signed)?.value
  }

  /** Expiration in Unix seconds to embed (`undefined`: no signed expiration). */
  static #stamp(options: CookieSignOptions | undefined): number | undefined {
    const { maxAge, expiresAt } = options ?? {}
    if (maxAge !== undefined && expiresAt !== undefined) throw CookieSigner.#option('maxAge and expiresAt are mutually exclusive')
    const now = Math.floor(Date.now() / 1000)
    if (expiresAt !== undefined) {
      // Validates the raw instant and rounds up: a Date < 1 s in the future stays valid.
      const time = expiresAt instanceof Date ? expiresAt.getTime() : Number.NaN
      if (!(time > Date.now())) throw CookieSigner.#option('expiresAt must be a valid future Date')
      return Math.min(Math.ceil(time / 1000), now + CookieSerializer.MAX_AGE)
    }
    if (maxAge === undefined) return undefined
    if (!Number.isSafeInteger(maxAge) || maxAge <= 0) throw CookieSigner.#option('maxAge must be a positive safe integer (seconds)')
    return now + Math.min(maxAge, CookieSerializer.MAX_AGE)
  }

  static #option(message: string): CookieError {
    return new CookieError(message, 'INVALID_OPTION')
  }

  static #equal(expected: string, given: Buffer): boolean {
    return timingSafeEqual(Buffer.from(expected), given)
  }

  static #validName(name: string): boolean {
    return typeof name === 'string' && CookieSerializer.NAME.test(name)
  }

  static #mac(key: KeyObject, name: string, value: string): string {
    return createHmac('sha256', key).update(`${name}=${value}`).digest('base64url')
  }
}
