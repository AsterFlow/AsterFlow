import { JWTError } from './JWTError'
import { JWTErrorCodes } from './JWTErrorCodes'

/**
 * Builder of `WWW-Authenticate` challenges for any scheme (RFC 9110 §11.6.1):
 * `<scheme> k="v", ...`, with every value in an escaped quoted-string (RFC 9110 §5.6.4).
 */
export class AuthChallenge {
  /** `token = 1*tchar` (RFC 9110 §5.6.2). */
  static readonly TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

  /** `token68` (RFC 9110 §11.2). */
  static readonly TOKEN68 = /^[A-Za-z0-9\-._~+/]+=*$/

  /** Maximum size of an `Authorization` header accepted by `parse()` (avoids work on huge headers). */
  static readonly MAX_LENGTH = 8192

  /** Scheme/credential separator: only SP (RFC 9110 §11.4, `1*SP`); TAB is malformed. */
  static readonly SEPARATOR = /^ +(\S+)$/

  /** End of the scheme: end of the string or any whitespace (TAB etc. become `INVALID_REQUEST` in `SEPARATOR`). */
  static readonly BOUNDARY = /^(?:$|\s)/

  /** Validates the scheme (`token`, RFC 9110 §5.6.2); an invalid one throws `TypeError`. */
  static #scheme(scheme: string): string {
    if (!AuthChallenge.TOKEN.test(scheme)) throw new TypeError(`Invalid auth scheme: ${JSON.stringify(scheme)}`)
    return scheme
  }

  /**
   * `<scheme> 1*SP token68` credential of an `Authorization` header (RFC 9110 §11.4, RFC 6750 §2.1).
   * `undefined` when absent or of another scheme (case-insensitive comparison, RFC 9110 §11.1).
   * Of the requested scheme but malformed (empty, TAB, inner space, comma-joined list, CR/LF,
   * above `MAX_LENGTH`) throws `JWTError` `INVALID_REQUEST`; an invalid scheme throws `TypeError`.
   */
  static parse(scheme: string, value: string | undefined): string | undefined {
    AuthChallenge.#scheme(scheme)
    if (value === undefined) return undefined
    const head = value.slice(0, scheme.length)
    // Case-insensitive comparison in ASCII only (RFC 9110 §11.1): `TOKEN` blocks U+212A and friends before toLowerCase.
    if (!AuthChallenge.TOKEN.test(head) || head.toLowerCase() !== scheme.toLowerCase()) return undefined
    if (!AuthChallenge.BOUNDARY.test(value.slice(scheme.length))) return undefined

    const match = value.length <= AuthChallenge.MAX_LENGTH ? AuthChallenge.SEPARATOR.exec(value.slice(scheme.length)) : null
    if (!match || !AuthChallenge.TOKEN68.test(match[1]!)) {
      throw new JWTError(`Malformed ${scheme} credentials`, JWTErrorCodes.INVALID_REQUEST)
    }
    return match[1]!
  }

  /**
   * Content of a quoted-string: removes controls except HTAB (qdtext allows HTAB,
   * RFC 9110 §5.6.4; removing CR/LF/NUL prevents header injection) and escapes `\` and `"`.
   * `String()` is a deliberate guard for JS callers that pass non-strings.
   */
  static quote(value: string): string {
    // eslint-disable-next-line no-control-regex
    return String(value).replace(/[\x00-\x08\x0a-\x1f\x7f]/g, '').replace(/[\\"]/g, '\\$&')
  }

  /** Challenge in the `<scheme> <token68>` form (e.g. `Negotiate abc==`); a value outside token68 throws `TypeError`. */
  static token68(scheme: string, value: string): string {
    AuthChallenge.#scheme(scheme)
    if (!AuthChallenge.TOKEN68.test(value)) throw new TypeError(`Invalid token68: ${JSON.stringify(value)}`)
    return `${scheme} ${value}`
  }

  /**
   * Header-safe challenge: not empty/only spaces and no controls except HTAB
   * (field-value, RFC 9110 §5.5; the same characters `quote()` removes and Node rejects).
   */
  static isSafe(value: string): boolean {
    // eslint-disable-next-line no-control-regex
    return value.trim() !== '' && !/[\x00-\x08\x0a-\x1f\x7f]/.test(value)
  }

  /**
   * Builds the challenge in parameter insertion order; `undefined` values are omitted.
   * A scheme or parameter name outside `token` throws `TypeError`.
   */
  static build(scheme: string, params: Readonly<Record<string, string | undefined>> = {}): string {
    AuthChallenge.#scheme(scheme)
    const parts: string[] = []
    for (const [name, value] of Object.entries(params)) {
      if (!AuthChallenge.TOKEN.test(name)) throw new TypeError(`Invalid auth-param name: ${JSON.stringify(name)}`)
      if (value !== undefined) parts.push(`${name}="${AuthChallenge.quote(value)}"`)
    }
    return parts.length > 0 ? `${scheme} ${parts.join(', ')}` : scheme
  }
}
