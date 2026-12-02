import { HttpErrorBody, type AsterResponse, type ErrorDetails } from '@asterflow/response'
import type { ProxyErrorCode } from '../types/proxy'

/** Error codes emitted by the proxy (`ProxyError`). */
export const ProxyErrorCodes = {
  BAD_GATEWAY: 'PROXY_BAD_GATEWAY',
  GATEWAY_TIMEOUT: 'PROXY_GATEWAY_TIMEOUT',
  FORBIDDEN_TARGET: 'PROXY_FORBIDDEN_TARGET',
  BODY_CONSUMED: 'PROXY_BODY_CONSUMED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE'
} as const satisfies Record<string, ProxyErrorCode>

/** Proxy failure, converted into the framework standard error body. */
export class ProxyError extends Error {
  constructor(
    readonly status: 403 | 413 | 500 | 502 | 504,
    readonly code: ProxyErrorCode,
    message: string,
    readonly details?: ErrorDetails,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'ProxyError'
  }

  toResponse(response: AsterResponse): AsterResponse {
    return response.status(this.status).json(HttpErrorBody.create(this.status, this.code, this.message, this.details))
  }
}
