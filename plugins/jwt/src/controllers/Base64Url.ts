import { JWTError } from './JWTError'
import { JWTErrorCodes } from './JWTErrorCodes'

/** Unpadded base64url (RFC 7515 §2), strict: `Buffer` silently ignores invalid characters. */
export class Base64Url {
  static readonly PATTERN = /^[A-Za-z0-9_-]+$/
  static readonly #encoder = new TextEncoder()
  static readonly #decoder = new TextDecoder('utf-8', { fatal: true })

  static encode(input: Uint8Array | string): string {
    const bytes = typeof input === 'string' ? Base64Url.#encoder.encode(input) : input
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url')
  }

  /**
   * Rejects empty, `+`, `/`, `=`, spaces and non-canonical encodings (leftover bits).
   * Returns the decoded `Buffer` itself (a `Uint8Array` view, possibly over the shared
   * pool): honor `byteOffset`/`byteLength` instead of reading `.buffer` whole.
   */
  static decode(input: string): Uint8Array {
    if (typeof input !== 'string' || !Base64Url.PATTERN.test(input)) {
      throw new JWTError('Invalid base64url segment', JWTErrorCodes.TOKEN_MALFORMED)
    }
    const buffer = Buffer.from(input, 'base64url')
    if (buffer.toString('base64url') !== input) {
      throw new JWTError('Non-canonical base64url segment', JWTErrorCodes.TOKEN_MALFORMED)
    }
    return buffer
  }

  static encodeJSON(value: unknown): string {
    return Base64Url.encode(JSON.stringify(value))
  }

  /** Strict UTF-8 (RFC 8725 §3.7) + JSON; any failure becomes `TOKEN_MALFORMED`. */
  static decodeJSON<T = unknown>(input: string): T {
    const bytes = Base64Url.decode(input)
    try {
      return JSON.parse(Base64Url.#decoder.decode(bytes)) as T
    } catch (cause) {
      throw new JWTError('Segment is not valid UTF-8 JSON', JWTErrorCodes.TOKEN_MALFORMED, { cause })
    }
  }

  /** ASCII/UTF-8 bytes of a string (signing input). */
  static bytes(input: string): Uint8Array {
    return Base64Url.#encoder.encode(input)
  }
}
