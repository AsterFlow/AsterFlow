import { SchemaValidator } from '@asterflow/router'
import type { WebSocketParseOptions, WebSocketParseResult } from '../types/websocketMessage'

const decoder = new TextDecoder()
const encoder = new TextEncoder()

/** Decoding and validation of received messages, and serialization of sent ones. */
export const WebSocketMessage = Object.freeze({
  /**
   * Without a schema, the data comes out raw (`string` for text, `Uint8Array` for binary).
   * With a schema: binary closes with 1003, invalid JSON or a schema failure with 1007.
   * Above `maxPayload` bytes: 1009. The reason is always fixed; what the
   * schema refused goes in `issues`, without the received value.
   */
  parse(raw: string | Uint8Array, isBinary: boolean, { schema, maxPayload, size }: WebSocketParseOptions = {}): WebSocketParseResult {
    if (maxPayload !== undefined) {
      const bytes = size ?? (typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength)
      if (bytes > maxPayload) return { ok: false, code: WebSocketCloseCode.MESSAGE_TOO_BIG, message: 'Message too big' }
    }

    if (!schema) {
      if (isBinary) return { ok: true, data: typeof raw === 'string' ? encoder.encode(raw) : raw }
      return { ok: true, data: typeof raw === 'string' ? raw : decoder.decode(raw) }
    }
    if (isBinary) return { ok: false, code: WebSocketCloseCode.UNSUPPORTED_DATA, message: 'Binary messages are not accepted' }

    let value: unknown
    try {
      value = JSON.parse(typeof raw === 'string' ? raw : decoder.decode(raw))
    } catch {
      return { ok: false, code: WebSocketCloseCode.INVALID_PAYLOAD, message: 'Invalid JSON' }
    }
    const result = SchemaValidator.validate(schema, value)
    if (result.success) return { ok: true, data: result.data }
    return { ok: false, code: WebSocketCloseCode.INVALID_PAYLOAD, message: 'Invalid message', issues: result.issues }
  },

  /** Outgoing data: text and binary untouched, the rest as JSON. */
  serialize(data: unknown): string | Uint8Array {
    if (typeof data === 'string' || data instanceof Uint8Array) return data
    if (data instanceof ArrayBuffer) return new Uint8Array(data)
    return JSON.stringify(data)
  }
})

/** Rules of close codes and reasons (RFC 6455 §7.4). */
export const WebSocketCloseCode = Object.freeze({
  /** Named codes used by the plugin (§7.4.1). */
  NORMAL: 1000,
  GOING_AWAY: 1001,
  UNSUPPORTED_DATA: 1003,
  INVALID_PAYLOAD: 1007,
  POLICY_VIOLATION: 1008,
  MESSAGE_TOO_BIG: 1009,
  INTERNAL_ERROR: 1011,

  /** Maximum bytes of the reason (125 of the control frame minus 2 of the code). */
  MAX_REASON_BYTES: 123,

  /** Codes the application can send: 1000-1003, 1007-1014 (except 1015) and 3000-4999. */
  isValid(code: number): boolean {
    if (!Number.isInteger(code)) return false
    if (code >= 3000 && code <= 4999) return true
    return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014)
  },

  /** Throws `RangeError` for forbidden codes (1004-1006, 1015, out of range). */
  assert(code: number): number {
    if (!WebSocketCloseCode.isValid(code)) throw new RangeError(`Invalid WebSocket close code: ${code}`)
    return code
  },

  /** Cuts the reason at 123 UTF-8 bytes without splitting a character. */
  truncateReason(reason: string): string {
    if (Buffer.byteLength(reason) <= WebSocketCloseCode.MAX_REASON_BYTES) return reason
    // encodeInto only writes whole characters; `read` counts the UTF-16 units read
    const { read } = encoder.encodeInto(reason, new Uint8Array(WebSocketCloseCode.MAX_REASON_BYTES))
    return reason.slice(0, read)
  }
})
