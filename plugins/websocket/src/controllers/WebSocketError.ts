import { HttpErrorBody, type AsterResponse, type ErrorDetails, type HttpHeader } from '@asterflow/response'

/** Rejection of a WebSocket handshake, with an HTTP status and a standardized error body. */
export class WebSocketError extends Error {
  readonly status: number
  readonly code: string
  readonly headers: Partial<Record<HttpHeader, string>>
  readonly details?: ErrorDetails

  constructor(status: number, code: string, message: string, headers: Partial<Record<HttpHeader, string>> = {}, details?: ErrorDetails) {
    super(message)
    this.name = 'WebSocketError'
    this.status = status
    this.code = code
    this.headers = headers
    this.details = details
  }

  /** Body `{ error, code, message, details? }`. */
  toJSON() {
    return HttpErrorBody.create(this.status, this.code, this.message, this.details)
  }

  /** HTTP response of the refusal, built from the request's response. */
  toResponse(response: AsterResponse): AsterResponse {
    for (const [name, value] of Object.entries(this.headers)) {
      if (value !== undefined) response.setHeader(name, value)
    }
    return response.status(this.status).json(this.toJSON())
  }
}
