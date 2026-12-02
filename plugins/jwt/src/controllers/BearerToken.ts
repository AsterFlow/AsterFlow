import { CookieParser } from '@asterflow/cookie'
import { AuthChallenge } from './AuthChallenge'
import type { BearerChallenge, BearerCredential } from '../types/bearer'

/** Token transport (RFC 6750): `Authorization` header, optional cookie and the `WWW-Authenticate` challenge. */
export class BearerToken {
  /**
   * Request credential: the header takes precedence over the cookie. Another
   * scheme (`Basic ...`) counts as absent; a malformed `Bearer` (empty,
   * token with a space, duplicated header joined by a comma) throws `INVALID_REQUEST`.
   */
  static fromHeaders(headers: Readonly<Record<string, string | undefined>>, cookieName?: string | false): BearerCredential | undefined {
    const header = BearerToken.fromAuthorization(headers.authorization)
    if (header !== undefined) return { token: header, source: 'header' }

    if (!cookieName) return undefined
    const token = CookieParser.parse(headers.cookie)[cookieName]
    return token ? { token, source: 'cookie' } : undefined
  }

  /**
   * Only the `Authorization` header value: `undefined` when absent or of another
   * scheme; a malformed `Bearer` (outside b64token) throws `INVALID_REQUEST`.
   */
  static fromAuthorization(value: string | undefined): string | undefined {
    return AuthChallenge.parse('Bearer', value)
  }

  /** `WWW-Authenticate` value (RFC 6750 §3) via `AuthChallenge`: every value goes in an escaped quoted-string. */
  static challenge({ realm, error, description, scope }: BearerChallenge): string {
    return AuthChallenge.build('Bearer', {
      realm,
      error: error || undefined,
      error_description: error && description ? description : undefined,
      scope: scope || undefined
    })
  }
}
