import { Mixin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import type { UnsignResult } from '../types/cookie'
import { CookieState } from './CookieState'
import { CookieStore } from './CookieStore'

/**
 * Cookies on `Request`, added by a mixin once per app.
 *
 * - `cookies` is lazy: the header is only read/parsed on first access and the
 *   (frozen) result becomes an own property of the instance. The setter keeps
 *   `request.extend({ cookies })` working (assigning to a getter without a setter throws).
 * - On a route with `.cookies(schema)`, `cookies` becomes the schema output
 *   (signed cookies already verified, keys outside the schema stripped by zod).
 * - `getCookie`/`getSignedCookie`/`unsignCookie` always read the raw header (a
 *   frozen object stored outside the instance), so other plugins (e.g.
 *   `@asterflow/auth`) see every cookie on any route, and writing to
 *   `request.cookies` does not change what they read.
 */
@Mixin.target(AsterRequest, { name: 'CookieRequest' })
export class CookieRequest extends Mixin.of(AsterRequest) {
  get cookies(): Readonly<Record<string, string>> {
    const cookies = CookieStore.raw(this)
    this.cookies = cookies
    return cookies
  }

  /** Stores `cookies` as an own property (per-request cache / typed view of the schema). */
  set cookies(value: Readonly<Record<string, string>>) {
    Object.defineProperty(this, 'cookies', { value, writable: true, configurable: true, enumerable: true })
  }

  /** Raw (decoded) value from the `Cookie` header, regardless of the route schema. */
  getCookie(name: string): string | undefined {
    return CookieStore.raw(this)[name]
  }

  /**
   * Verifies a signed cookie from the header (cached per request; frozen
   * result): `value`, `rotated` (old secret: reissue with
   * `response.resignCookie`) and `expiresAt`. `undefined` if missing, tampered with
   * or expired. Throws `SECRET_MISSING` without `secrets`.
   */
  unsignCookie(name: string): UnsignResult | undefined {
    return CookieStore.unsign(this, name, () => CookieState.signer(this))
  }

  /** Value of a signed cookie, or `undefined` if missing/tampered/expired. Throws `SECRET_MISSING` without `secrets`. */
  getSignedCookie(name: string): string | undefined {
    return this.unsignCookie(name)?.value
  }

  /** `true` if the signed cookie is valid but was signed with an old secret (reissue with `resignCookie`). */
  isCookieRotated(name: string): boolean {
    return this.unsignCookie(name)?.rotated === true
  }
}
