import { HttpErrorBody, type AsterResponse, type ErrorDetails, type HttpHeader } from '@asterflow/response'
import { STATUS_CODES } from 'node:http'

/** Recusa de um handshake WebSocket, com status HTTP e corpo de erro padronizado. */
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

  /** Corpo `{ error, code, message, details? }`. */
  toJSON() {
    return HttpErrorBody.create(this.status, this.code, this.message, this.details)
  }

  /** Resposta HTTP (Bun, ou GET sem upgrade) a partir da resposta do pedido. */
  toResponse(response: AsterResponse): AsterResponse {
    for (const [name, value] of Object.entries(this.headers)) {
      if (value !== undefined) response.setHeader(name, value)
    }
    return response.status(this.status).json(this.toJSON())
  }

  /** Resposta HTTP/1.1 crua para um socket de upgrade do Node (que já saiu do `node:http`). */
  toRaw(): string {
    const body = JSON.stringify(this.toJSON())
    const headers = {
      Connection: 'close',
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(body)),
      ...this.headers
    }
    const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`)
    return `HTTP/1.1 ${this.status} ${STATUS_CODES[this.status] ?? 'Error'}\r\n${lines.join('\r\n')}\r\n\r\n${body}`
  }
}
