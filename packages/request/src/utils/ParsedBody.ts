import type { IncomingMessage } from 'http'
import { parse as parseQs } from 'querystring'
import { BodyLimit } from './BodyLimit'
import { IncomingBody } from './IncomingBody'

/**
 * Corpo de um `IncomingMessage` lido pelo próprio AsterFlow (Node, ou
 * Express/Fastify sem body parser com `maxBodyBytes`): bytes uma vez só,
 * parse pelo `Content-Type`.
 */
export class ParsedBody {
  /** Parse dos bytes pelo `Content-Type`: JSON, form urlencoded ou texto. `label` prefixa o erro. */
  static parse(bytes: Uint8Array, contentType: string, label: string): unknown {
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf-8').trim()
    try {
      if (contentType.includes('application/json')) return text ? JSON.parse(text) : {}
      if (contentType.includes('application/x-www-form-urlencoded')) return text ? parseQs(text) : {}
      return text || ''
    } catch (err) {
      throw new Error(`[${label}] Failed to parse body as ${contentType}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** Tamanho em bytes de um corpo `string`/`Uint8Array`; `undefined` para o resto (objeto já parseado, sem corpo). */
  static sizeOf(body: unknown): number | undefined {
    if (typeof body === 'string') return Buffer.byteLength(body)
    return body instanceof Uint8Array ? body.byteLength : undefined
  }

  /**
   * Para Express/Fastify: `getBody()` que respeita `maxBodyBytes`.
   * - corpo já parseado por um parser do framework: `Content-Length` e
   *   corpos `string`/`Buffer` (ou `rawBody`) contra o limite;
   * - sem parser (`body` indefinido) e com limite: o corpo cru é lido aqui,
   *   contando bytes (vale para chunked), e os bytes ficam para `getBodyStream()`.
   * Sem limite o comportamento antigo é mantido (`body ?? {}`).
   */
  static framework(message: IncomingMessage, label: string, read: () => { body: unknown, rawBody?: unknown, limit: number | undefined, drain?: { cap?: number, timeoutMs?: number } }) {
    let bytes: Promise<Uint8Array> | undefined
    let parsed: Promise<unknown> | undefined
    let size: number | undefined
    return {
      getBody(options?: { limit?: number }): Promise<unknown> {
        const { body, rawBody, limit: global, drain } = read()
        const limit = options?.limit ?? global
        if (parsed) return parsed
        if (limit === undefined) {
          size = ParsedBody.sizeOf(rawBody ?? body)
          return Promise.resolve(body ?? {})
        }
        BodyLimit.checkDeclared(message.headers['content-length'], limit)
        if (body !== undefined) {
          BodyLimit.checkParsed(rawBody ?? body, limit)
          size = ParsedBody.sizeOf(rawBody ?? body)
          return Promise.resolve(body)
        }
        // `getBodyStream()` antes de `getBody()` já entregou o corpo: reler daria `{}` silencioso.
        if (IncomingBody.isClaimed(message)) return Promise.reject(new Error(`[${label}] Request body was already consumed by getBodyStream(); call getBody() before getBodyStream()`))
        const stream = IncomingBody.stream(message, drain)
        if (!stream) return Promise.resolve({})
        bytes = BodyLimit.bytes(stream, limit, drain)
        parsed = bytes.then((value) => (size = value.byteLength) === 0 ? {} : ParsedBody.parse(value, message.headers['content-type'] ?? '', label))
        return parsed
      },
      /** Bytes lidos aqui, ou de um corpo `string`/`Buffer` já parseado; `undefined` para objetos. */
      getBodySize: (): number | undefined => size,
      getBodyStream(): ReadableStream<Uint8Array> | null {
        return bytes ? IncomingBody.fromBuffer(bytes) : IncomingBody.stream(message, read().drain)
      }
    }
  }
}
