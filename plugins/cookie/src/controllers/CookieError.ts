import type { CookieErrorCode } from '../types/cookie'

/** Erro de configuração/uso de cookies (nome inválido, atributo inválido, segredo ausente...). */
export class CookieError extends Error {
  override readonly name = 'CookieError'

  constructor(message: string, readonly code: CookieErrorCode) {
    super(message)
  }
}
