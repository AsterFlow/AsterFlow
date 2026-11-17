/**
 * Contrato oficial de erro do AsterFlow.
 *
 * Toda resposta de erro - do core, dos adapters e dos plugins oficiais -
 * usa o mesmo corpo:
 *
 *   { error, code, message, details? }
 *
 * - `error`   - rótulo canônico do status HTTP (`UNSUPPORTED_MEDIA_TYPE`, ...).
 * - `code`    - código específico do erro (`INVALID_MIME_TYPE`, ...).
 * - `message` - mensagem legível.
 * - `details` - contexto opcional (campo, mimeType, issues de validação, ...).
 */

/** Rótulo canônico de erro por status HTTP. */
export const ERROR_LABELS = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'VALIDATION_ERROR',
  429: 'TOO_MANY_REQUESTS',
  /** Não padronizado (nginx): o cliente fechou a conexão antes da resposta. */
  499: 'CLIENT_CLOSED_REQUEST',
  500: 'INTERNAL_SERVER_ERROR',
  503: 'SERVICE_UNAVAILABLE'
} as const

/** Rótulo canônico: um dos rótulos do mapa ou o fallback `HTTP_<status>`. */
export type ErrorLabel = (typeof ERROR_LABELS)[keyof typeof ERROR_LABELS] | `HTTP_${number}`

/** Contexto do erro (campo, mimeType, issues de validação, ...). */
export type ErrorDetails = Record<string, unknown>

/** Corpo de erro oficial: `{ error, code, message, details? }`. */
export interface ErrorBody {
  error: ErrorLabel
  code: string
  message: string
  details?: ErrorDetails
}

/** Corpo de sucesso oficial: `{ message, data }`. */
export interface SuccessBody<TData = unknown> {
  message: string
  data: TData
}
