import { HttpErrorBody, type AsterResponse, type ErrorDetails } from '@asterflow/response'
import type { ProxyErrorCode } from '../types/proxy'

/** Falha do proxy, convertida no corpo de erro padrão do framework. */
export class ProxyError extends Error {
  constructor(
    readonly status: 403 | 500 | 502 | 504,
    readonly code: ProxyErrorCode,
    message: string,
    readonly details?: ErrorDetails,
    options?: { cause?: unknown }
  ) {
    super(message, options)
    this.name = 'ProxyError'
  }

  toResponse(response: AsterResponse): AsterResponse {
    return response.status(this.status).json(HttpErrorBody.create(this.status, this.code, this.message, this.details))
  }
}
