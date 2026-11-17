import { Readable } from 'stream'
import { MultipartError, ErrorCodes } from '../types/multipart'

function isReadable(value: unknown): value is Readable {
  return typeof value === 'object' && value !== null && 'pipe' in value && typeof value.pipe === 'function'
}

/**
 * Resolves the raw request object handed to `AsterRequest` (which differs per
 * adapter - Node, Express, Fastify, Bun) into something we can pipe into
 * busboy. Returns `null` when the request has no body to read (e.g. a Bun
 * `Request` with a null body).
 */
export function resolveStream(raw: unknown): Readable | null {
  // Node & Express: `raw` is (or extends) http.IncomingMessage
  if (isReadable(raw)) return raw

  // Fastify: `raw` is a FastifyRequest, whose real IncomingMessage lives at `.raw`
  if (typeof raw === 'object' && raw !== null && 'raw' in raw && isReadable(raw.raw)) return raw.raw

  // Bun: `raw` is a Web API Request, whose body is a ReadableStream<Uint8Array> | null
  if (raw instanceof Request) return raw.body && Readable.fromWeb(raw.body)

  throw new MultipartError(
    'Unsupported request type for multipart parsing',
    ErrorCodes.PARSE_ERROR
  )
}
