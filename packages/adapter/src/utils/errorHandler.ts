import {
  AsterResponse,
  HttpErrorBody,
  isAsterResponse
} from '@asterflow/response'
import type { AdapterLogger } from '../types/logger'

/** What Express (`http-errors`, `body-parser`) and Fastify put on the errors they raise. */
interface FrameworkError {
  /** HTTP status chosen by the framework (`http-errors`). */
  status?: unknown
  /** HTTP status chosen by the framework (Fastify). */
  statusCode?: unknown
  /** Body limit that was exceeded (`body-parser`). */
  limit?: unknown
}

/** Standardized adapter responses and errors (internal to the package). */
export class AdapterErrors {
  /**
   * Converts any thrown value into a 500 response in the official format
   * (`HttpErrorBody.internal`: fixed message, reason only outside production). A
   * thrown `AsterResponse` is passed through as is. `Response`: the app's effective
   * class (`classes.get(AsterResponse)`, with mixins).
   */
  static toResponse(err: unknown, logger?: AdapterLogger, Response: typeof AsterResponse = AsterResponse): AsterResponse {
    if (isAsterResponse(err)) return err

    if (logger) logger.error('Unhandled exception in adapter', err)
    else console.error('Unhandled exception in adapter:', err)
    return new Response().status(500).json(HttpErrorBody.internal(err))
  }

  /**
   * Converts an error raised by the host framework before AsterFlow ran (body
   * parser, malformed `Content-Type`...). A 4xx keeps its status in the official
   * format, with a fixed message (the framework one may quote the body);
   * anything else is a 500, as in `toResponse()`.
   *
   * @param err - What the framework raised.
   * @param logger - Adapter logger.
   * @param Response - Effective response class of the app.
   * @returns The response to send.
   */
  static fromFramework(err: unknown, logger?: AdapterLogger, Response: typeof AsterResponse = AsterResponse): AsterResponse {
    if (isAsterResponse(err) || typeof err !== 'object' || err === null) return AdapterErrors.toResponse(err, logger, Response)
    const { status, statusCode, limit }: FrameworkError = err
    const code = Number(status ?? statusCode)
    if (code === 413) {
      const details = typeof limit === 'number' ? { limit } : undefined
      return new Response().status(413).json(HttpErrorBody.create(413, 'PAYLOAD_TOO_LARGE', details ? `Request body exceeds the limit of ${limit} bytes` : 'Request body is too large', details))
    }
    if (code === 400) return new Response().status(400).json(HttpErrorBody.create(400, 'INVALID_BODY', 'Request body could not be read'))
    if (code > 400 && code < 500) return new Response().status(code).json(HttpErrorBody.create(code, HttpErrorBody.label(code), 'The request was refused before routing'))
    return AdapterErrors.toResponse(err, logger, Response)
  }

  /**
   * Response for an adapter without `onRequest` defined (an app configuration
   * error, not a request error).
   */
  static missingHandler(Response: typeof AsterResponse = AsterResponse): AsterResponse {
    return new Response().status(500).json(HttpErrorBody.create(500, 'INTERNAL_ERROR', 'The onRequest() function must be defined before the listen() function.'))
  }

  /** Any thrown value as an `Error` (the original is kept in `cause`). */
  static toError(err: unknown): Error {
    return err instanceof Error ? err : new Error(String(err), { cause: err })
  }

  /** Last resort when not even the standardized 500 could be sent. */
  static bare(): Response {
    return new Response(null, { status: 500 })
  }
}
