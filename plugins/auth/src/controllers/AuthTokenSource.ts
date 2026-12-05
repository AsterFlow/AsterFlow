import type { CookieSigner } from '@asterflow/cookie'
import { parseCookie } from 'cookie'
import { AuthChallenge } from '@asterflow/jwt'
import type { AsterRequest } from '@asterflow/request'
import { AuthErrorCodes } from './AuthError'
import { AuthError } from './AuthError'
import type { AuthTokenReader } from '../types/tokenSource'

/*
 * Where a strategy reads the credential from, exported as the `AuthTokenSource` namespace.
 * Each factory returns an `AuthTokenReader`: `undefined` when there is no credential, and
 * `AuthError` (`INVALID_REQUEST`/`TOKEN_INVALID`) when it is malformed or tampered with.
 * Any function of that type is a source too.
 */

/**
 * `Authorization: <scheme> <credential>` via `AuthChallenge.parse` from `@asterflow/jwt`
 * (scheme case-insensitive in ASCII only, RFC 9110 §11.1; token68 credential; up to `MAX_LENGTH`).
 * A different scheme counts as absent; the right scheme with a malformed value (empty, TAB,
 * inner space, duplicated header joined by a comma, too long) throws `INVALID_REQUEST`
 * with the `JWTError` as `cause`. An invalid scheme throws `TypeError` at construction.
 */
export function authorization(scheme = 'Bearer'): AuthTokenReader {
  AuthChallenge.parse(scheme, undefined)
  return (request) => {
    try {
      return AuthChallenge.parse(scheme, request.getHeaders().authorization)
    } catch (cause) {
      throw new AuthError('Malformed authorization header', AuthErrorCodes.INVALID_REQUEST, { cause })
    }
  }
}

/** Raw value of a header (`x-api-key`); empty counts as absent. */
export function header(name: string): AuthTokenReader {
  const key = name.toLowerCase()
  return (request) => request.getHeaders()[key] || undefined
}

/**
 * Cookie `name`, read with `parseCookie` (does not depend on the cookie plugin
 * mixin). With `signer`, a value without a valid signature throws `TOKEN_INVALID`.
 */
export function cookie(name: string, { signer }: { signer?: CookieSigner } = {}): AuthTokenReader {
  return (request) => {
    const value = parseCookie(request.getHeaders().cookie ?? '')[name]
    if (!value) return undefined
    if (!signer) return value
    const verified = signer.verify(name, value)
    if (verified === undefined) throw new AuthError('Cookie signature mismatch', AuthErrorCodes.TOKEN_INVALID)
    return verified
  }
}

/**
 * Query string parameter, read from the already parsed URL (`request.url`).
 * Avoid it for tokens (RFC 6750 §2.3); it exists for legacy API keys.
 * A repeated parameter is ambiguous and throws `INVALID_REQUEST`.
 */
export function query(name: string): AuthTokenReader {
  return (request) => {
    const value = param(request, name)
    if (Array.isArray(value)) throw new AuthError('Repeated query credential', AuthErrorCodes.INVALID_REQUEST)
    return value || undefined
  }
}

/**
 * Value of a query parameter. `request.url` is a `RequestUrl` and today
 * returns a `Map` (pinned by the `query` source tests); if the core changes the
 * format, it falls back to `URLSearchParams` over the pathname instead of breaking.
 * A repeated one becomes an array.
 */
function param(request: AsterRequest, name: string): string | string[] | undefined {
  const parsed: unknown = request.url.getSearchParams()
  if (parsed instanceof Map) return parsed.get(name) as string | string[] | undefined
  const pathname = request.getTarget()
  const params = new URLSearchParams(pathname.slice(pathname.indexOf('?') + 1 || pathname.length))
  const values = params.getAll(name)
  return values.length > 1 ? values : values[0]
}
