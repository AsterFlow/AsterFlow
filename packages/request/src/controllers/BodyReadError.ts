import type { BodyErrorCode, BodyLimitOptions } from '../types/bodyLimit'

const CODES: ReadonlySet<unknown> = new Set<BodyErrorCode>(['BODY_TOO_LARGE', 'INVALID_BODY', 'BODY_TIMEOUT', 'BODY_ABORTED'])

/** `code` of an error that also carries an HTTP `status`, or `undefined`: an application error may use the same code. */
function codeOf(err: unknown): unknown {
  return err instanceof Error && 'code' in err && 'status' in err && typeof err.status === 'number' ? err.code : undefined
}

/**
 * The request body could not be read or parsed. `status` is the HTTP status that
 * describes the failure; the message is safe to send to the client (it never quotes
 * the body). Prefer the static `is()` to `instanceof`: it also recognizes errors of
 * another installed copy of the package.
 */
export abstract class BodyReadError extends Error {
  abstract readonly code: BodyErrorCode
  abstract readonly status: number

  /** `true` for any body failure (too large, invalid, timeout, aborted). */
  static is(err: unknown): err is BodyReadError {
    return CODES.has(codeOf(err))
  }
}

/** Body larger than `maxBodyBytes`, or than the `maxBytes` of one `getBody()` call. */
export class BodyTooLargeError extends BodyReadError {
  override readonly name = 'BodyTooLargeError'
  readonly code = 'BODY_TOO_LARGE'
  readonly status = 413

  /** `true` when the exceeded limit is the `maxBytes` of a call, not the app limit. */
  readonly perCall: boolean

  constructor(readonly limit: number, options: BodyLimitOptions = {}) {
    super(`Request body exceeds the ${options.perCall ? 'per-call ' : ''}limit of ${limit} bytes`)
    this.perCall = options.perCall ?? false
  }

  static override is(err: unknown): err is BodyTooLargeError {
    return codeOf(err) === 'BODY_TOO_LARGE'
  }
}

/** Body that does not match its `Content-Type` (malformed JSON). The parser error is in `cause`. */
export class InvalidBodyError extends BodyReadError {
  override readonly name = 'InvalidBodyError'
  readonly code = 'INVALID_BODY'
  readonly status = 400

  static override is(err: unknown): err is InvalidBodyError {
    return codeOf(err) === 'INVALID_BODY'
  }
}

/** The client took longer than `bodyTimeoutMs` to send the body. */
export class BodyTimeoutError extends BodyReadError {
  override readonly name = 'BodyTimeoutError'
  readonly code = 'BODY_TIMEOUT'
  readonly status = 408

  constructor(readonly timeoutMs: number) {
    super(`Request body was not received within ${timeoutMs} ms`)
  }

  static override is(err: unknown): err is BodyTimeoutError {
    return codeOf(err) === 'BODY_TIMEOUT'
  }
}

/** The connection ended before the whole body arrived. The transport error, if any, is in `cause`. */
export class BodyAbortedError extends BodyReadError {
  override readonly name = 'BodyAbortedError'
  readonly code = 'BODY_ABORTED'
  readonly status = 499

  constructor(cause?: unknown) {
    super('The connection was closed before the request body was complete', { cause })
  }

  static override is(err: unknown): err is BodyAbortedError {
    return codeOf(err) === 'BODY_ABORTED'
  }
}
