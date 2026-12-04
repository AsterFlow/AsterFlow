import {
  AsterResponse,
  HttpErrorBody,
  isAsterResponse
} from '@asterflow/response'
import type { AdapterLogger } from '../types/adapter'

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
