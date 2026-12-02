import { Mixin } from '@asterflow/plugin'
import { AsterResponse } from '@asterflow/response'
import type { CookieOptions, CookieScope, UnsignResult } from '../types/cookie'
import type { ResolvedCookieState } from '../types/cookieState'
import type { CookieLine } from '../types/cookieStore'
import { DEFAULT_COOKIE_OPTIONS } from './cookieDefaults'
import { CookieSerializer } from './CookieSerializer'
import { CookieState } from './CookieState'
import { CookieStore } from './CookieStore'

/** Expiration date used by `clearCookie`. */
const EPOCH = new Date(0)

/**
 * `Set-Cookie` helpers on the `Response`, added by a mixin once per app.
 *
 * The core `setCookie` keeps only `name -> value` (one entry per name). That
 * is why the plugin writes full lines with the core `appendHeader` (the same
 * lines as `appendCookie`), without touching `response.context.cookies`. The key is
 * name + Domain + Path (RFC 6265 §4.1.1/§5.3 step 11): the same name in different
 * scopes produces several lines (e.g. logout on the host and on `Domain=.example.com`);
 * the same scope replaces the previous line (removed from `headerLines` by
 * tuple identity, without affecting lines of other plugins).
 *
 * The replacement uses the protected `headerLines` tuples of `AsterResponse`.
 *
 * The helpers are `static #`: mixins copy only the instance members into the
 * app class, so instance `#` fields/methods would not exist there.
 */
@Mixin.target(AsterResponse, { name: 'CookieResponse' })
export class CookieResponse extends Mixin.of(AsterResponse) {
  /** Sets a cookie; `options` overrides the plugin defaults (`undefined` keys are ignored). */
  cookie(name: string, value: string, options?: CookieOptions): this {
    CookieResponse.#write(this, name, value, CookieResponse.#resolve(this, options).options)
    return this
  }

  /**
   * Sets a cookie signed with the primary secret. With `maxAge`/`expires`
   * (from the call or the plugin defaults), the same validity (capped at 400
   * days) goes inside the signature and is enforced on the server. A validity that is already
   * over (`maxAge <= 0`, `expires` in the past) clears the cookie: a value signed without an
   * expiration would be valid forever. Without `secrets` it throws `SECRET_MISSING`.
   */
  signedCookie(name: string, value: string, options?: CookieOptions): this {
    const { state, options: resolved } = CookieResponse.#resolve(this, options)
    const signer = CookieState.requireSigner(state)
    // One read of the clock: `expires` may pass between two of them.
    const maxAge = CookieSerializer.lifetime(resolved)
    const isSession = resolved.maxAge === undefined && resolved.expires === undefined
    const signed = maxAge === undefined && !isSession ? '' : signer.sign(name, value, isSession ? undefined : { maxAge })
    CookieResponse.#write(this, name, signed, resolved)
    return this
  }

  /**
   * Re-issues a verified signed cookie (e.g. `request.unsignCookie(name)` with
   * `rotated`) with the primary secret, keeping the remaining validity: with
   * `expiresAt`, the new cookie expires at the same instant (in the browser and on the
   * server), ignoring the defaults `maxAge`; without `expiresAt` it equals
   * `signedCookie` (a defaults `maxAge` still applies). If `expiresAt` already
   * passed, it clears the cookie instead of re-issuing it. Without `secrets` it throws `SECRET_MISSING`.
   */
  resignCookie(name: string, result: UnsignResult, options?: Omit<CookieOptions, 'maxAge' | 'expires'>): this {
    const { expiresAt } = result
    if (expiresAt === undefined) return this.signedCookie(name, result.value, options)
    if (expiresAt.getTime() <= Date.now()) return this.clearCookie(name, options)

    const { state, options: resolved } = CookieResponse.#resolve(this, options)
    // The same instant in the browser (`Expires`) and under the MAC (`expiresAt`); the defaults `maxAge` does not apply here.
    const lifetime: CookieOptions = { ...resolved, maxAge: undefined, expires: expiresAt }
    CookieResponse.#write(this, name, CookieState.requireSigner(state).sign(name, result.value, { expiresAt }), lifetime)
    return this
  }

  /**
   * Expires the cookie (`Max-Age=0` + `Expires` in 1970). `path`/`domain` must be the
   * ones of the original cookie; to clear several scopes, call it once per scope.
   */
  clearCookie(name: string, options?: Omit<CookieOptions, 'maxAge' | 'expires'>): this {
    return this.cookie(name, '', { ...options, maxAge: 0, expires: EPOCH })
  }

  /**
   * Registers an already serialized `Set-Cookie` line (e.g. the one from `@asterflow/session`)
   * in the scope name + `scope.domain` + `scope.path`: replaces the previous line of the
   * same scope, including one from `cookie`/`clearCookie`. `line` is not validated.
   */
  setCookieLine(name: string, line: string, scope?: CookieScope): this {
    const key = `${name};${scope?.domain?.toLowerCase().replace(/^\./, '') ?? ''};${CookieResponse.#scopePath(scope?.path)}`
    const lines = CookieStore.lines(this)
    const previous = lines.get(key)
    if (previous) {
      const index = this.headerLines.indexOf(previous)
      if (index !== -1) this.headerLines.splice(index, 1)
      lines.delete(key)
    }
    const entry: CookieLine = ['Set-Cookie', line]
    lines.set(key, entry)
    this.headerLines.push(entry)
    return this
  }

  /** `Set-Cookie` lines set by the plugin on this response (the ones still present), in send order. */
  getSetCookies(): string[] {
    const present = new Set(this.headerLines)
    return CookieStore.peekLines(this).filter((entry) => present.has(entry)).map(([, line]) => line)
  }

  /**
   * Path of the scope key: absent, empty or without a leading `/` are the same
   * scope, the browser default-path (RFC 6265 §5.2.4/§5.1.4). It does not become `/`:
   * the default-path depends on the request URL. (`cookie()` rejects an empty or
   * relative path; only `setCookieLine` receives those scopes.)
   */
  static #scopePath(path: string | undefined): string {
    return path?.startsWith('/') ? path : ''
  }

  /** App state (one prototype chain lookup) and options merged over the defaults. */
  static #resolve(response: object, options: CookieOptions | undefined): { state: ResolvedCookieState | undefined, options: CookieOptions } {
    const state = CookieState.of(response)
    return { state, options: CookieSerializer.mergeOptions(state?.defaults ?? DEFAULT_COOKIE_OPTIONS, options) }
  }

  /** Serializes with already resolved options and registers the line in the name + Domain + Path scope. */
  static #write(response: CookieResponse, name: string, value: string, resolved: CookieOptions): void {
    response.setCookieLine(name, CookieSerializer.serialize(name, value, resolved), resolved)
  }
}
