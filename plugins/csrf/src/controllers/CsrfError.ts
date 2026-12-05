import type { CsrfErrorCode, CsrfFailure, CsrfFailureCode } from '../types/csrf'

/** Plugin configuration/usage error (missing secret, missing session...). */
export class CsrfError extends Error {
  override readonly name = 'CsrfError'

  constructor(message: string, readonly code: CsrfErrorCode, options?: ErrorOptions) {
    super(message, options)
  }
}

/** Stable codes of the plugin error responses. */
export const CSRF_FAILURE_CODES = Object.freeze({
  TOKEN_MISSING: 'CSRF_TOKEN_MISSING',
  TOKEN_INVALID: 'CSRF_TOKEN_INVALID',
  TOKEN_MALFORMED: 'CSRF_TOKEN_MALFORMED',
  ORIGIN_MISMATCH: 'CSRF_ORIGIN_MISMATCH',
  FETCH_SITE_REJECTED: 'CSRF_FETCH_SITE_REJECTED',
  SESSION_MISSING: 'CSRF_SESSION_MISSING'
} as const)

/** The plugin rejections (frozen, single source of truth). @internal */
export const CsrfFailures = Object.freeze({
  /** Token missing from the header and the body. */
  TOKEN_MISSING: failure(403, CSRF_FAILURE_CODES.TOKEN_MISSING, 'CSRF token missing'),
  /** Same code as `TOKEN_MISSING`, but says why the body was not read. */
  BODY_NOT_INSPECTED: failure(403, CSRF_FAILURE_CODES.TOKEN_MISSING, 'CSRF token missing: body not inspected (over the body limit or already streamed); send the token in the header'),
  /** Token does not match the expected one. */
  TOKEN_INVALID: failure(403, CSRF_FAILURE_CODES.TOKEN_INVALID, 'CSRF token invalid'),
  /** Token with an invalid format. */
  TOKEN_MALFORMED: failure(403, CSRF_FAILURE_CODES.TOKEN_MALFORMED, 'CSRF token malformed'),
  /** `Origin`/`Referer` outside the allowlist. */
  ORIGIN_MISMATCH: failure(403, CSRF_FAILURE_CODES.ORIGIN_MISMATCH, 'Request origin is not allowed'),
  /** Cross-site `Sec-Fetch-Site` without a trusted origin. */
  FETCH_SITE_REJECTED: failure(403, CSRF_FAILURE_CODES.FETCH_SITE_REJECTED, 'Cross-site request rejected'),
  /** Synchronizer mode used without a session. */
  SESSION_MISSING: failure(500, CSRF_FAILURE_CODES.SESSION_MISSING, 'CSRF synchronizer mode requires a session')
})

function failure(status: CsrfFailure['status'], code: CsrfFailureCode, message: string): CsrfFailure {
  return Object.freeze({ status, code, message })
}
