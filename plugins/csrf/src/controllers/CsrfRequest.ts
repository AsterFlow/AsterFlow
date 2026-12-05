import { Mixin } from '@asterflow/plugin'
import { stringifySetCookie } from 'cookie'
import { AsterRequest, type AnyAsterRequest } from '@asterflow/request'
import { CsrfError } from './CsrfError'
import * as CsrfGuard from './CsrfGuard'
import type { CsrfRotateOptions } from '../types/csrf'
import type { DoubleSubmitSettings, ResolvedCsrfSettings } from '../types/csrfSettings'
import * as CsrfStore from './CsrfStore'
import * as CsrfTokens from './CsrfTokens'

/**
 * `request.csrfToken()` / `request.csrfRotate()`.
 *
 * - double-submit: reuses the valid cookie of the current session (several tabs
 *   keep working); otherwise signs a new one and schedules the `Set-Cookie`.
 *   A cookie signed with an old secret is re-issued with the primary one.
 * - synchronizer: reuses the session token or stores a new one.
 *
 * `csrfToken()` is idempotent per request (with `mask`, the underlying value
 * is the same, but each call returns a different mask) as long as the session ID does not
 * change; `csrfRotate()` always produces a new one (call it after login/privilege change,
 * OWASP). Everything after the session is resolved is synchronous, so simultaneous calls
 * agree on one token. The helpers live in `CsrfStore` (mixins only copy instance members).
 *
 * @internal
 */
@Mixin.target(AsterRequest, { name: 'CsrfRequest' })
export class CsrfRequest extends Mixin.of(AsterRequest) {
  async csrfToken(): Promise<string> {
    const settings = CsrfStore.expect(this).settings
    const token = settings.mode === 'synchronizer'
      ? await CsrfRequest.#sessionToken(this, settings, false)
      : await CsrfRequest.#cookieToken(this, settings)
    return settings.mask ? CsrfTokens.mask(token) : token
  }

  /** Drops the current token and issues another one (new cookie or new value in the session). */
  async csrfRotate(options: CsrfRotateOptions = {}): Promise<string> {
    const settings = CsrfStore.expect(this).settings
    const token = settings.mode === 'synchronizer'
      ? await CsrfRequest.#sessionToken(this, settings, true)
      : CsrfRequest.#issue(this, settings, options.sessionId ?? await settings.sessionId(this), options.sessionId !== undefined)
    return settings.mask ? CsrfTokens.mask(token) : token
  }

  /** Token kept in the session, which is the only place it is read from. */
  static async #sessionToken(request: AnyAsterRequest, settings: ResolvedCsrfSettings, rotate: boolean): Promise<string> {
    const session = await settings.session(request)
    if (!session) throw new CsrfError('The synchronizer mode requires a session on the request: register `@asterflow/session` or set `session`', 'SESSION_MISSING')
    const stored = rotate ? undefined : session.get(settings.sessionKey)
    if (typeof stored === 'string' && stored !== '') return stored
    const token = CsrfTokens.generate(settings.tokenBytes)
    session.set(settings.sessionKey, token)
    return token
  }

  static async #cookieToken(request: AnyAsterRequest, settings: DoubleSubmitSettings): Promise<string> {
    const sessionId = await settings.sessionId(request)
    const issued = request.locals.csrfToken
    if (issued && (issued.pinned || issued.sessionId === sessionId)) return issued.token

    const current = CsrfGuard.cookie(request.getHeaders(), settings)
    const verified = current === undefined ? undefined : CsrfTokens.verify(settings.signer, settings.cookieName, sessionId, current)
    // After a first token was issued the cookie of the request is about to be replaced.
    if (issued || current === undefined || !verified || verified.rotated) return CsrfRequest.#issue(request, settings, sessionId, false)
    request.locals.csrfToken = { token: current, sessionId, pinned: false }
    return current
  }

  /** Signs a new token and schedules its cookie on the response of the request. */
  static #issue(request: AnyAsterRequest, settings: DoubleSubmitSettings, sessionId: string | undefined, pinned: boolean): string {
    const response = request.locals.csrfResponse
    if (!response) throw new CsrfError('csrfToken() needs the response of the current request', 'STATE_MISSING')
    const token = CsrfTokens.sign(settings.signer, settings.cookieName, sessionId, settings.tokenBytes)
    CsrfStore.setCookie(response, stringifySetCookie({ ...settings.cookieOptions, name: settings.cookieName, value: token }))
    request.locals.csrfToken = { token, sessionId, pinned }
    return token
  }
}
