import type { CsrfErrorCode } from '../types/csrf'

/** Plugin configuration/usage error (missing secret, missing session...). */
export class CsrfError extends Error {
  override readonly name = 'CsrfError'

  constructor(message: string, readonly code: CsrfErrorCode) {
    super(message)
  }
}
