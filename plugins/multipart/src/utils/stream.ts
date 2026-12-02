import type { Readable, Writable } from 'stream'
import { MultipartError, ErrorCodes } from '../controllers/MultipartError'

function isReadable(value: unknown): value is Readable {
  return typeof value === 'object' && value !== null && 'pipe' in value && typeof value.pipe === 'function'
}

/**
 * Where a multipart body comes from: a Node `Readable` (Node, Express, Fastify)
 * that is piped into busboy, or a Web `Request` (Bun) whose body is pumped
 * directly by {@link pumpWebBody}, skipping the `Readable.fromWeb` bridge.
 */
export type BodySource =
  | { readonly kind: 'node', readonly stream: Readable }
  | { readonly kind: 'web', readonly request: Request, readonly body: ReadableStream<Uint8Array> }

/** Options of {@link pumpWebBody}. */
export interface PumpOptions {
  /** Largest declared `Content-Length` read in one `arrayBuffer()` call (bounded fast path). */
  readonly fastPathLimit: number
  /** Receives every chunk before it is parsed (total body limit). */
  readonly onChunk: (chunk: Uint8Array) => void
  /** Polled between chunks: `true` once the parse settled, so pumping stops early. */
  readonly isStopped: () => boolean
}

/**
 * Resolves the raw request object handed to `AsterRequest` (which differs per
 * adapter - Node, Express, Fastify, Bun) into a {@link BodySource}. Returns
 * `null` when the request has no body to read (e.g. a Bun `Request` with a null body).
 *
 * @throws {MultipartError} When the request shape is not supported.
 */
export function resolveBody(raw: unknown): BodySource | null {
  // Node & Express: `raw` is (or extends) http.IncomingMessage
  if (isReadable(raw)) return { kind: 'node', stream: raw }

  // Fastify: `raw` is a FastifyRequest, whose real IncomingMessage lives at `.raw`
  if (typeof raw === 'object' && raw !== null && 'raw' in raw && isReadable(raw.raw)) return { kind: 'node', stream: raw.raw }

  // Bun: `raw` is a Web API Request, whose body is a ReadableStream<Uint8Array> | null
  if (raw instanceof Request) return raw.body ? { kind: 'web', request: raw, body: raw.body } : null

  throw new MultipartError(
    'Unsupported request type for multipart parsing',
    ErrorCodes.PARSE_ERROR
  )
}

/** Zero-copy view of a `Uint8Array` as a `Buffer`. */
const toBuffer = (chunk: Uint8Array): Buffer => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)

/** Resolves once `sink` can take more data, or once it closes (so a destroyed sink never hangs the pump). */
function waitDrain(sink: Writable): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      sink.off('drain', done)
      sink.off('close', done)
      resolve()
    }
    sink.on('drain', done)
    sink.on('close', done)
  })
}

/**
 * Feeds a Web `Request` body into `sink` (busboy) and ends it.
 *
 * - Fast path: when `Content-Length` is declared and within `fastPathLimit`, the
 *   body is read with a single `arrayBuffer()` and written at once (busboy still
 *   applies every limit while parsing that buffer).
 * - Otherwise the `ReadableStream` is iterated directly with backpressure
 *   (waits for `drain`), and stops - cancelling the body - as soon as
 *   `isStopped()` reports that the parse already failed, so limits trip mid-stream.
 *
 * @returns Rejects with the body's read error, if any.
 */
export async function pumpWebBody(
  source: Extract<BodySource, { kind: 'web' }>,
  sink: Writable,
  options: PumpOptions
): Promise<void> {
  const declared = Number(source.request.headers.get('content-length') ?? Number.NaN)
  if (declared > 0 && declared <= options.fastPathLimit) {
    const data = await source.request.arrayBuffer()
    if (!options.isStopped()) sink.end(Buffer.from(data))
    return
  }

  const reader = source.body.getReader()
  for (;;) {
    if (options.isStopped()) {
      await reader.cancel().catch(() => {})
      return
    }
    const { done, value } = await reader.read()
    if (done) break
    options.onChunk(value)
    if (options.isStopped()) continue
    if (!sink.write(toBuffer(value))) await waitDrain(sink)
  }
  if (!options.isStopped()) sink.end()
}
