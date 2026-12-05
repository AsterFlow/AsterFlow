import type { CookieErrorCode } from '../types/cookie'

/** Cookie configuration/usage error (invalid name, invalid attribute, missing secret...). */
export class CookieError extends Error {
  override readonly name = 'CookieError'

  constructor(message: string, readonly code: CookieErrorCode, options?: { cause?: unknown }) {
    super(message, options)
  }
}
