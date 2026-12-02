import type { StreamBody } from '@asterflow/response'

/** Upstream response as seen by `HttpProxy`, independent of the transport. */
export interface Upstream {
  /** Upstream status code. */
  readonly status: number
  /** Mutable copy of the upstream headers (owned by the proxy). */
  readonly headers: Headers
  /** `true` when the transport decodes this `Content-Encoding` (the header and size do not apply to what is delivered). */
  readonly decoded: boolean
  /** Body for `response.stream()`; `finish` runs once it ends, fails or is cancelled. */
  body(finish: () => void): StreamBody
  /** Releases the body without reading it (a hook failed before streaming). */
  cancel(): void
}

/** Request handed to a transport. */
export interface UpstreamRequest {
  /** Final upstream URL. */
  url: URL
  /** Uppercase method. */
  method: string
  /** Sanitized upstream headers (may be adjusted by the transport, e.g. `Content-Type`). */
  headers: Headers
  /** Body as `requestBody()` produced it. */
  body: RequestInit['body']
  /** Aborts the upstream request (timeouts and client disconnection). */
  signal: AbortSignal
}
