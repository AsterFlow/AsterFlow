import signature from 'cookie-signature'
import type { CookieSignerOptions, UnsignResult } from '../types/cookie'
import { CookieError } from './CookieError'
import { CookieSerializer } from './CookieSerializer'

/**
 * Cookie signing over `cookie-signature` (HMAC-SHA256, constant-time compare).
 *
 * The MAC covers `name=value`, so a signed value cannot be moved to another cookie.
 * Rotation: `secrets[0]` signs; every secret verifies, in order.
 * Expiry is the cookie's `Max-Age`/`Expires`; enforce server-side lifetimes in your session store.
 */
export class CookieSigner {
  /** Minimum size of a secret in UTF-8 bytes. */
  static readonly MIN_SECRET_BYTES = 32

  readonly #secrets: readonly string[]

  /**
   * @param secrets - `[0]` signs, all verify.
   * @throws {CookieError} `SECRET_MISSING`, `INVALID_SECRET` or `SECRET_TOO_SHORT` (unless `allowWeakSecrets`).
   */
  constructor(secrets: string | readonly string[], { allowWeakSecrets = false }: CookieSignerOptions = {}) {
    const list = typeof secrets === 'string' ? [secrets] : [...secrets]
    if (list.length === 0) throw new CookieError('At least one cookie secret is required', 'SECRET_MISSING')
    if (list.some((secret) => typeof secret !== 'string' || secret.length === 0)) {
      throw new CookieError('Cookie secrets must be non-empty strings', 'INVALID_SECRET')
    }
    if (!allowWeakSecrets && list.some(weak)) {
      throw new CookieError(
        `Secrets must have at least ${CookieSigner.MIN_SECRET_BYTES} bytes; generate one with \`openssl rand -base64 32\`, or set \`allowWeakSecrets: true\` for local use`,
        'SECRET_TOO_SHORT'
      )
    }
    this.#secrets = Object.freeze(list)
  }

  /** Number of secrets. */
  get size(): number {
    return this.#secrets.length
  }

  /** `true` if some secret is shorter than `MIN_SECRET_BYTES`. */
  get hasWeakSecret(): boolean {
    return this.#secrets.some(weak)
  }

  toJSON(): { secrets: number } {
    return { secrets: this.size }
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return `CookieSigner { secrets: ${this.size} [redacted] }`
  }

  sign(name: string, value: string): string {
    if (!valid(name)) throw new CookieError(`Invalid cookie name: ${JSON.stringify(name)}`, 'INVALID_NAME')
    if (typeof value !== 'string') throw new CookieError('Cookie value must be a string', 'INVALID_VALUE')
    return signature.sign(`${name}=${value}`, this.#secrets[0]!).slice(name.length + 1)
  }

  /** Frozen result if the signature matches some secret; `undefined` otherwise. */
  unsign(name: string, signed: string): UnsignResult | undefined {
    if (!valid(name) || typeof signed !== 'string') return undefined
    for (const [index, secret] of this.#secrets.entries()) {
      const result = signature.unsign(`${name}=${signed}`, secret)
      if (result !== false) return Object.freeze({ value: result.slice(name.length + 1), rotated: index > 0 })
    }
    return undefined
  }

  /** `unsign` shortcut that returns only the value. */
  verify(name: string, signed: string): string | undefined {
    return this.unsign(name, signed)?.value
  }
}

function weak(secret: string): boolean {
  return Buffer.byteLength(secret) < CookieSigner.MIN_SECRET_BYTES
}

function valid(name: string): boolean {
  return typeof name === 'string' && CookieSerializer.NAME.test(name)
}
