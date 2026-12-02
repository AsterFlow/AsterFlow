import { HttpErrorBody, type AsterResponse, type ErrorDetails } from '@asterflow/response'

/** Multipart error codes. */
export const ErrorCodes = {
  LIMIT_BODY_SIZE: 'LIMIT_BODY_SIZE',
  LIMIT_FILE_SIZE: 'LIMIT_FILE_SIZE',
  LIMIT_FILE_COUNT: 'LIMIT_FILE_COUNT',
  LIMIT_FIELD_SIZE: 'LIMIT_FIELD_SIZE',
  LIMIT_FIELD_COUNT: 'LIMIT_FIELD_COUNT',
  LIMIT_PARTS: 'LIMIT_PARTS',
  INVALID_MIME_TYPE: 'INVALID_MIME_TYPE',
  INVALID_EXTENSION: 'INVALID_EXTENSION',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  FIELD_REQUIRED: 'FIELD_REQUIRED',
  FIELD_TOO_MANY_FILES: 'FIELD_TOO_MANY_FILES',
  FIELD_NOT_ALLOWED: 'FIELD_NOT_ALLOWED',
  PARSE_ERROR: 'PARSE_ERROR',
  STORAGE_ERROR: 'STORAGE_ERROR'
} as const

/** Multipart error code (values of `ErrorCodes`). */
export type ErrorCode = typeof ErrorCodes[keyof typeof ErrorCodes]

/** Multipart error with its code and HTTP status. */
export class MultipartError extends Error {
  /** HTTP status of each multipart error code. */
  static readonly STATUS: Record<ErrorCode, number> = {
    LIMIT_BODY_SIZE: 413,
    LIMIT_FILE_SIZE: 413,
    LIMIT_FILE_COUNT: 413,
    LIMIT_FIELD_SIZE: 413,
    LIMIT_FIELD_COUNT: 413,
    LIMIT_PARTS: 413,
    INVALID_MIME_TYPE: 415,
    INVALID_EXTENSION: 415,
    VALIDATION_FAILED: 422,
    FIELD_REQUIRED: 422,
    FIELD_TOO_MANY_FILES: 422,
    FIELD_NOT_ALLOWED: 422,
    PARSE_ERROR: 400,
    STORAGE_ERROR: 500
  }

  override readonly name = 'MultipartError'

  constructor(message: string, readonly code: ErrorCode, readonly details?: ErrorDetails, options?: ErrorOptions) {
    super(message, options)
  }

  /**
   * The server could not write the upload (disk full, permissions...). The filesystem
   * error stays in `cause` for the log; the client gets a 500 without paths.
   */
  static storage(cause: unknown): MultipartError {
    return new MultipartError('Unable to store the uploaded file', ErrorCodes.STORAGE_ERROR, undefined, { cause })
  }

  get status(): number {
    return MultipartError.STATUS[this.code]
  }

  /**
   * Standard `{ error, code, message, details? }` response: `error` is the canonical
   * label of the status (415 → `UNSUPPORTED_MEDIA_TYPE`) and `code` the multipart code.
   */
  toResponse(response: AsterResponse): AsterResponse {
    return response.status(this.status).json(HttpErrorBody.create(this.status, this.code, this.message, this.details))
  }
}
