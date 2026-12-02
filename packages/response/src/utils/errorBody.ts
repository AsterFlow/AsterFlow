import type { ErrorBody, ErrorDetails, ErrorLabel } from '../types/error'

/** Canonical error label per HTTP status. */
export const ERROR_LABELS = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  408: 'REQUEST_TIMEOUT',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'VALIDATION_ERROR',
  429: 'TOO_MANY_REQUESTS',
  /** Non-standard (nginx): the client closed the connection before the response. */
  499: 'CLIENT_CLOSED_REQUEST',
  500: 'INTERNAL_SERVER_ERROR',
  503: 'SERVICE_UNAVAILABLE'
} as const

const LABELS: Record<number, ErrorLabel> = ERROR_LABELS

/** A variable name, so that bundlers do not replace `process.env.NODE_ENV` by its value at build time. */
const ENVIRONMENT: string = ['NODE', 'ENV'].join('_')
/** Values of `NODE_ENV` in which a 500 tells the reason. */
const EXPOSING_ENVIRONMENTS: ReadonlySet<string | undefined> = new Set(['development', 'test'])

/** Builders of the framework's standard error bodies. */
export class HttpErrorBody {
  /**
   * HTTP status -> canonical error label. A status outside the map falls back to
   * `HTTP_<status>`.
   */
  static label(status: number): ErrorLabel {
    return LABELS[status] ?? `HTTP_${status}`
  }

  /**
   * Builds the error body in the official format: `{ error, code, message, details? }`.
   *
   * `error` comes from the HTTP status (it is always the canonical label) and `code` is the
   * specific error code - the caller decides the `code`, the framework decides
   * the `error`.
   */
  static create(status: number, code: string, message: string, details?: ErrorDetails): ErrorBody {
    return {
      error: HttpErrorBody.label(status),
      code,
      message,
      ...(details !== undefined ? { details } : {})
    }
  }

  /**
   * 500 body of an unhandled exception, with a fixed message. The message of the error only goes
   * in `details.reason` when `NODE_ENV` is `development` or `test`.
   */
  static internal(err: unknown): ErrorBody {
    return HttpErrorBody.create(
      500,
      'INTERNAL_ERROR',
      'Internal server error',
      EXPOSING_ENVIRONMENTS.has(globalThis.process?.env[ENVIRONMENT])
        ? { reason: err instanceof Error ? err.message : String(err) }
        : undefined
    )
  }
}
