import { IncomingMessage, type ServerResponse } from 'http'
import type { BodySettings, MessageDrainOptions } from '../types/bodyLimit'
import type { FrameworkBody } from '../types/parsedBody'
import type { BaseBodyOptions } from '../types/request'
import { BodyAbortedError, BodyTooLargeError } from '../controllers/BodyReadError'
import { BodyLimit, DEFAULT_MAX_BODY_BYTES } from './BodyLimit'
import { BodyParser } from './BodyParser'
import { startBodyTimeout } from './BodyTimeout'
import { IncomingBody } from './IncomingBody'

/** Bytes of every request without a body (shared: nothing is ever written to it). */
const NO_BODY: Promise<Uint8Array> = Promise.resolve(new Uint8Array())

/**
 * Whether the headers already say there is no body: an HTTP/1 request without
 * `Transfer-Encoding` and without `Content-Length` (or with `0`) ends at the headers
 * (RFC 9112 §6.3). Only a real `IncomingMessage` qualifies: structural messages may
 * carry data that no header announces.
 */
function isBodyless(message: IncomingMessage): boolean {
  if (!(message instanceof IncomingMessage) || message.httpVersionMajor !== 1) return false
  const { 'content-length': length, 'transfer-encoding': encoding } = message.headers
  return encoding === undefined && (length === undefined || length === '0')
}

/**
 * Body of an `IncomingMessage` for the Node, Express and Fastify requests: the bytes are read
 * once, parsed by `BodyParser` and kept, so `getBodyStream()` can hand them over again. A body
 * that a framework parser already produced is used as it is.
 */
export class MessageBody {
  #bytes: Promise<Uint8Array> | undefined = undefined
  #size: number | undefined = undefined
  readonly #message: IncomingMessage
  readonly #output: ServerResponse | undefined
  readonly #framework: (() => FrameworkBody) | undefined

  constructor(message: IncomingMessage, output?: ServerResponse, framework?: () => FrameworkBody) {
    this.#message = message
    this.#output = output
    this.#framework = framework
  }

  /** Bytes read, or of an already parsed `string`/`Buffer` body; `undefined` when unknown. */
  get size(): number | undefined {
    return this.#size
  }

  /** Parsed body. `AsterRequest` memoizes it. */
  async read(settings: BodySettings, options?: BaseBodyOptions): Promise<unknown> {
    const message = this.#message
    const limit = options?.limit ?? settings.limits?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
    const parsed = this.#framework?.()
    if (parsed?.body !== undefined && parsed.body !== null) return this.#check(parsed, limit)
    if (isBodyless(message)) {
      this.#bytes = NO_BODY
      this.#size = 0
      return {}
    }
    if (IncomingBody.isClaimed(message)) throw new Error('The request body was already taken by getBodyStream(); call getBody() before it')
    if (message.destroyed && message.complete === false) throw new BodyAbortedError()
    // Read by a framework parser (`null` is a valid JSON body) or by foreign code.
    if (IncomingBody.isConsumed(message)) return parsed?.body === null ? null : {}

    this.#bytes = this.#collect(limit, settings)
    const bytes = await this.#bytes
    this.#size = bytes.byteLength
    return BodyParser.parse(bytes, message.headers['content-type'])
  }

  /** Raw body: the bytes already read, or the live stream (`null` when something else consumed it). */
  stream(settings: BodySettings): ReadableStream<Uint8Array> | null {
    return this.#bytes ? IncomingBody.fromBuffer(this.#bytes) : IncomingBody.stream(this.#message, this.#drainOptions(settings))
  }

  #check({ body, rawBody }: FrameworkBody, limit: number): unknown {
    BodyLimit.checkDeclared(this.#message.headers['content-length'], limit)
    this.#size = BodyLimit.sizeOf(rawBody ?? body)
    if (this.#size !== undefined && this.#size > limit) throw new BodyTooLargeError(limit)
    return body
  }

  #drainOptions(settings: BodySettings): MessageDrainOptions {
    return { ...settings.getDrainOptions(), output: this.#output }
  }

  /** Reads every byte. On a failure the listeners are removed and the rest of the body is discarded. */
  #collect(limit: number, settings: BodySettings): Promise<Uint8Array> {
    const message = this.#message
    return new Promise<Uint8Array>((resolve, reject) => {
      const chunks: Buffer[] = []
      let total = 0
      const detach = () => {
        stopTimeout()
        message.off('data', onData)
        message.off('end', onEnd)
        message.off('error', onAbort)
        message.off('close', onAbort)
      }
      const fail = (err: Error) => {
        detach()
        IncomingBody.drain(message, this.#drainOptions(settings))
        reject(err)
      }
      const onData = (chunk: Buffer | string) => {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        total += bytes.length
        if (total > limit) return fail(new BodyTooLargeError(limit))
        chunks.push(bytes)
      }
      const onEnd = () => {
        detach()
        resolve(chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks))
      }
      const onAbort = (cause?: Error) => fail(new BodyAbortedError(cause))
      const stopTimeout = startBodyTimeout(settings.limits?.bodyTimeoutMs, fail)
      try {
        BodyLimit.checkDeclared(message.headers['content-length'], limit)
      } catch (err) {
        return fail(err as BodyTooLargeError)
      }
      message.on('data', onData)
      message.on('end', onEnd)
      message.on('error', onAbort)
      message.on('close', onAbort)
    })
  }
}
