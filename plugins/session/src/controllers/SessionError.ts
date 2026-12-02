import type { SessionErrorCode } from '../types/session'

/** Session plugin error, with a stable `code`. */
export class SessionError extends Error {
  override readonly name = 'SessionError'

  constructor(message: string, readonly code: SessionErrorCode) {
    super(message)
  }
}
