import type { ERROR_LABELS } from '../utils/HttpErrorBody'

/**
 * Official AsterFlow error contract.
 *
 * Every error response - from the core, the adapters and the official plugins -
 * uses the same body:
 *
 *   { error, code, message, details? }
 *
 * - `error`   - canonical label of the HTTP status (`UNSUPPORTED_MEDIA_TYPE`, ...).
 * - `code`    - specific error code (`INVALID_MIME_TYPE`, ...).
 * - `message` - readable message.
 * - `details` - optional context (field, mimeType, validation issues, ...).
 *
 * @module
 */

/** Canonical label: one of the map labels or the `HTTP_<status>` fallback. */
export type ErrorLabel = (typeof ERROR_LABELS)[keyof typeof ERROR_LABELS] | `HTTP_${number}`

/** Error context (field, mimeType, validation issues, ...). */
export type ErrorDetails = Record<string, unknown>

/** Official error body: `{ error, code, message, details? }`. */
export interface ErrorBody {
  /** Canonical label of the HTTP status. */
  error: ErrorLabel
  /** Specific error code. */
  code: string
  /** Readable message. */
  message: string
  /** Optional context. */
  details?: ErrorDetails
}

/** Official success body: `{ message, data }`. */
export interface SuccessBody<TData = unknown> {
  /** Readable message. */
  message: string
  /** Result. */
  data: TData
}
