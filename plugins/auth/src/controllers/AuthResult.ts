import { AuthErrorCodes } from './AuthError'
import type { AuthFailureCode } from '../types/auth'
import { AuthError } from './AuthError'
import type { AuthFail, AuthOutcome, AuthPass, AuthSkip } from '../types/result'

/**
 * Severity of each failure: when several strategies fail, the most severe
 * wins (unavailability/bug before malformed request, before a bad credential).
 */
const SEVERITY: Readonly<Record<AuthFailureCode, number>> = {
  UNAVAILABLE: 4,
  INTERNAL: 4,
  INVALID_REQUEST: 3,
  TOKEN_EXPIRED: 2,
  TOKEN_INVALID: 1
}

/* Builders of the `AuthStrategy.authenticate` result, exported as the `AuthResult` namespace. */

export function skip(): AuthSkip {
  return { status: 'skip' }
}

export function success<User>(user: User, extra: { roles?: readonly string[], scopes?: readonly string[] } = {}): AuthPass<User> {
  return { status: 'success', user, ...extra }
}

/**
 * Result of a user lookup: `success`, or `fail('TOKEN_INVALID')` when nobody was
 * found (`null`, `undefined` or `false`, whatever the database client returns).
 */
export function fromUser<User>(user: User | null | undefined | false, extra?: { roles?: readonly string[], scopes?: readonly string[] }): AuthPass<User> | AuthFail {
  return isUser(user) ? success(user, extra) : fail(AuthErrorCodes.TOKEN_INVALID)
}

/** `false` for `null`, `undefined` and `false`: none of them is ever an authenticated user. */
export function isUser<User>(user: User | null | undefined | false): user is User {
  return user !== null && user !== undefined && user !== false
}

/**
 * Checks what a strategy really returned, so a custom one cannot authenticate nobody:
 * a `success` without a user becomes `TOKEN_INVALID`, and anything that is not one of
 * the three outcomes (a forgotten `return`, a typo in `status`) becomes `INTERNAL`.
 */
export function checked(result: AuthOutcome<unknown>): AuthOutcome<unknown> {
  switch (result?.status) {
  case 'skip':
  case 'fail':
    return result
  case 'success':
    return isUser(result.user) ? result : fail(AuthErrorCodes.TOKEN_INVALID)
  default:
    return fail(AuthErrorCodes.INTERNAL, new TypeError('authenticate() must return skip(), success(user) or fail(code)'))
  }
}

export function fail(code: AuthFailureCode, cause?: unknown): AuthFail {
  return cause === undefined ? { status: 'fail', code } : { status: 'fail', code, cause }
}

/**
 * Failure from an exception: an `AuthError` with a failure code keeps the
 * code; anything else is a server bug (`INTERNAL`, logged 500).
 */
export function fromError(error: unknown): AuthFail {
  if (error instanceof AuthError && Object.hasOwn(SEVERITY, error.code)) return fail(error.code as AuthFailureCode, error)
  return fail(AuthErrorCodes.INTERNAL, error)
}

/** `true` if the failure indicates a server problem (goes to the error log). */
export function isServerFailure(result: AuthFail): boolean {
  return SEVERITY[result.code] === SEVERITY.INTERNAL
}

/** The more severe of the two failures (tie: the first). */
export function worst(current: AuthFail | undefined, next: AuthFail): AuthFail {
  return current && SEVERITY[current.code] >= SEVERITY[next.code] ? current : next
}
