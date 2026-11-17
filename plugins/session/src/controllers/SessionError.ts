import type { SessionErrorCode } from '../types/session'

/** Erro do plugin de sessão, com `code` estável. */
export class SessionError extends Error {
  override readonly name = 'SessionError'

  constructor(message: string, readonly code: SessionErrorCode) {
    super(message)
  }
}
