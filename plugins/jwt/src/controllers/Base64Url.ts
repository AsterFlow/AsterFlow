import { JWTErrorCodes } from '../types/jwt'
import { JWTError } from './JWTError'

/** base64url sem padding (RFC 7515 §2), estrito: o `Buffer` ignora caracteres inválidos em silêncio. */
export class Base64Url {
  static readonly PATTERN = /^[A-Za-z0-9_-]+$/
  static readonly #encoder = new TextEncoder()
  static readonly #decoder = new TextDecoder('utf-8', { fatal: true })

  static encode(input: Uint8Array | string): string {
    const bytes = typeof input === 'string' ? Base64Url.#encoder.encode(input) : input
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url')
  }

  /** Rejeita vazio, `+`, `/`, `=`, espaços e codificações não canônicas (bits de sobra). */
  static decode(input: string): Uint8Array {
    if (typeof input !== 'string' || !Base64Url.PATTERN.test(input)) {
      throw new JWTError('Invalid base64url segment', JWTErrorCodes.TOKEN_MALFORMED)
    }
    const buffer = Buffer.from(input, 'base64url')
    if (buffer.toString('base64url') !== input) {
      throw new JWTError('Non-canonical base64url segment', JWTErrorCodes.TOKEN_MALFORMED)
    }
    return new Uint8Array(buffer)
  }

  static encodeJSON(value: unknown): string {
    return Base64Url.encode(JSON.stringify(value))
  }

  /** UTF-8 estrito (RFC 8725 §3.7) + JSON; qualquer falha vira `TOKEN_MALFORMED`. */
  static decodeJSON<T = unknown>(input: string): T {
    const bytes = Base64Url.decode(input)
    try {
      return JSON.parse(Base64Url.#decoder.decode(bytes)) as T
    } catch (cause) {
      throw new JWTError('Segment is not valid UTF-8 JSON', JWTErrorCodes.TOKEN_MALFORMED, { cause })
    }
  }

  /** Bytes ASCII/UTF-8 de uma string (entrada de assinatura). */
  static bytes(input: string): Uint8Array {
    return Base64Url.#encoder.encode(input)
  }
}
