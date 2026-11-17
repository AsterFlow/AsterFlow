import type { CsrfErrorCode } from '../types/csrf'

/** Erro de configuração/uso do plugin (segredo ausente, sessão ausente...). */
export class CsrfError extends Error {
  override readonly name = 'CsrfError'

  constructor(message: string, readonly code: CsrfErrorCode) {
    super(message)
  }
}
