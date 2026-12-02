import { CookieParser } from '@asterflow/cookie'
import { HttpErrorBody, type AsterResponse } from '@asterflow/response'
import { BodyTooLargeError, type AnyAsterRequest } from '@asterflow/request'
import { CsrfFailures } from './CsrfFailures'
import type { CsrfFailure } from '../types/csrf'
import { CsrfFetchMetadata } from './CsrfFetchMetadata'
import { CsrfOrigin } from './CsrfOrigin'
import type { CsrfPolicy, ResolvedCsrfSettings } from '../types/csrfSettings'
import type { CsrfGuardHeaders, CsrfSubmitted } from '../types/csrfGuard'
import { CsrfTokens } from './CsrfTokens'

/** Body types the token may come from (forms and JSON; never multipart or the query string). */
const FORM = /^application\/x-www-form-urlencoded\b/i
const JSON_TYPE = /^application\/(?:[\w.+-]+\+)?json\b/i

/**
 * CSRF gate of an unsafe request, in order: Fetch Metadata,
 * `Origin`/`Referer`, stored token (cookie/session) and, last, the
 * sent token (header or body field). The body is only read if everything before passed.
 *
 * @internal
 */
export class CsrfGuard {
  static async verify(request: AnyAsterRequest, settings: ResolvedCsrfSettings, policy: CsrfPolicy): Promise<CsrfFailure | undefined> {
    const headers = request.getHeaders()
    if (policy.fetchMetadata) {
      const rejected = CsrfFetchMetadata.check(headers, policy.trusted)
      if (rejected) return rejected
    }
    if (policy.originCheck !== false) {
      const rejected = CsrfOrigin.check(headers, policy.originCheck, policy.trusted, settings.selfOrigins)
      if (rejected) return rejected
    }

    if (settings.mode === 'synchronizer') {
      const session = await settings.session(request)
      if (!session) return CsrfFailures.SESSION_MISSING
      const stored = session.get(settings.sessionKey)
      // Without a stored token there is nothing to compare: the body is not even read.
      if (typeof stored !== 'string' || stored === '') return CsrfFailures.TOKEN_MISSING
      const submitted = await CsrfGuard.submitted(request, headers, settings, policy)
      if (!submitted || !('value' in submitted)) return submitted ?? CsrfFailures.TOKEN_MISSING
      return CsrfTokens.matches(stored, submitted.value, settings.mask) ? undefined : CsrfFailures.TOKEN_INVALID
    }

    const cookie = CsrfGuard.cookie(headers, settings)
    if (cookie === undefined) return CsrfFailures.TOKEN_MISSING
    // Signature + session binding before any I/O: a forged cookie does not even read the body.
    if (!CsrfTokens.verify(settings.signer, settings.cookieName, await settings.sessionId(request), cookie)) return CsrfFailures.TOKEN_INVALID
    const submitted = await CsrfGuard.submitted(request, headers, settings, policy)
    if (!submitted || !('value' in submitted)) return submitted ?? CsrfFailures.TOKEN_MISSING
    return CsrfTokens.matches(cookie, submitted.value, settings.mask) ? undefined : CsrfFailures.TOKEN_INVALID
  }

  /** Value of the token cookie, if present. */
  static cookie(headers: CsrfGuardHeaders, settings: ResolvedCsrfSettings): string | undefined {
    const value = CookieParser.parse(headers.cookie)[settings.cookieName]
    return value === '' ? undefined : value
  }

  /**
   * Sent token: header first; otherwise the body field (only urlencoded/JSON).
   * The body comes from the core's memoized `getBody()` (the handler gets the same
   * value, without re-reading), bounded for this call by `maxBodyBytes` and by the app
   * limit. A body above the limit (including chunked) or already delivered as a stream is
   * not inspected, and a malformed one carries no token.
   */
  static async submitted(request: AnyAsterRequest, headers: CsrfGuardHeaders, settings: ResolvedCsrfSettings, policy: CsrfPolicy): Promise<CsrfSubmitted> {
    const header = headers[policy.header]
    if (header) return CsrfGuard.#shape(header)
    if (policy.bodyField === false) return undefined

    const type = headers['content-type'] ?? ''
    const form = FORM.test(type)
    if (!form && !JSON_TYPE.test(type)) return undefined
    if (request.bodyState === 'streamed') return CsrfFailures.BODY_NOT_INSPECTED

    let body: unknown
    try {
      body = await request.getBody({ maxBytes: settings.maxBodyBytes })
    } catch (err) {
      return BodyTooLargeError.is(err) ? CsrfFailures.BODY_NOT_INSPECTED : undefined
    }

    if (typeof body === 'string' && form) body = Object.fromEntries(new URLSearchParams(body))
    if (typeof body !== 'object' || body === null) return undefined
    const value: unknown = Reflect.get(body, policy.bodyField)
    return typeof value === 'string' && value !== '' ? CsrfGuard.#shape(value) : undefined
  }

  /** Standard error response (`HttpErrorBody`). */
  static reject(response: AsterResponse, failure: CsrfFailure): AsterResponse {
    const body = HttpErrorBody.create(failure.status, failure.code, failure.message)
    return failure.status === 500 ? response.internalServerError(body) : response.forbidden(body)
  }

  static #shape(value: string): CsrfSubmitted {
    return CsrfTokens.wellFormed(value) ? { value } : CsrfFailures.TOKEN_MALFORMED
  }
}
