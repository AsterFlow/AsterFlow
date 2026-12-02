import type { Runtime } from '@asterflow/adapter'
import type { AsterRequest } from '@asterflow/request'

/** Request accepted by the proxy (any runtime); `getBody()` is `unknown`. */
export type ProxyRequest = AsterRequest<Runtime>

/** Minimal logger used by the proxy (compatible with the core `Logger`). */
export interface ProxyLogger {
  /** Debug log. */
  debug(message: string, details?: Record<string, unknown>): void
  /** Non-fatal warning. */
  warn(message: string, details?: Record<string, unknown>): void
  /** Error with an optional cause. */
  error(message: string, error?: unknown, details?: Record<string, unknown>): void
}

/** Context handed to the header rewrite hooks. */
export interface ProxyContext {
  /** Original client request. */
  request: ProxyRequest
  /** Final upstream URL. */
  url: URL
  /** Resolved target (origin + base path). */
  target: URL
  /** Prefix removed from the path (absent in `.proxy()` and with `stripPrefix: false`). */
  prefix?: string
  /** Upstream status (only in `rewriteResponseHeaders`). */
  status?: number
}

/**
 * Proxy target. A string becomes `{ target }`. A function is evaluated on every
 * request; in that case `allowedHosts` is required (SSRF), unless
 * `allowAnyHost: true` is passed explicitly.
 */
export type ProxyTargetValue = string | URL | ((request: ProxyRequest) => string | URL)

/** Path rewrite: a function or a `regex -> replacement` map (the first one that matches). */
export type PathRewrite = ((path: string, request: ProxyRequest) => string) | Record<string, string>

/** Options of a target (without the `target`). */
export interface ProxyOptions {
  /** Rewrites the path sent to the upstream (after removing the prefix). */
  rewrite?: PathRewrite
  /** Prefix routes: removes the matched prefix from the path (default `true`). */
  stripPrefix?: boolean
  /**
   * `Host` sent to the upstream: `false` (default) keeps the client one, `true` uses the
   * target host. The TLS name and the certificate check always use the target host.
   */
  changeOrigin?: boolean
  /** `X-Forwarded-For/Proto/Host` (default `true`). */
  xForwarded?: boolean
  /**
   * Trusts the received `X-Forwarded-*`/`Forwarded` (default `false`: they are
   * removed, the client cannot forge them). The address is appended to the chain,
   * the received protocol and host are kept, and `Location` is rewritten to
   * that public origin. Turn it on only behind a proxy that sets these headers.
   */
  trustForwarded?: boolean
  /** RFC 7239 `Forwarded` header (default `false`). */
  forwarded?: boolean
  /** Pseudonym of this proxy in the `Via` header (RFC 9110 §7.6.3). Off by default. */
  via?: string
  /**
   * ms the upstream may take to answer, counted from the last piece of the request body
   * it was given; exceeding it becomes 504 (default 30000, 0 turns it off). The time
   * spent waiting for the client to upload does not count.
   */
  timeout?: number
  /** Total ms, including the response body; 0 (default) turns it off. */
  proxyTimeout?: number
  /**
   * Largest request body forwarded to this target, in bytes; above it the client gets 413.
   * Default: the `maxBodyBytes` of the app (1 MiB). `Infinity` forwards any size.
   */
  maxBodyBytes?: number
  /** Adjusts the headers sent to the upstream (mutates or returns a new `Headers`). */
  rewriteRequestHeaders?: (headers: Headers, context: ProxyContext) => Headers | void
  /** Adjusts the headers returned to the client (mutates or returns a new `Headers`). */
  rewriteResponseHeaders?: (headers: Headers, context: ProxyContext) => Headers | void
  /** Rewrites `Location`/`Content-Location` that point to the target (default `true`). */
  rewriteLocation?: boolean
  /**
   * Hosts accepted when `target` is a function: `host` (any port) or
   * `host:port`. Compared after normalizing with `URL` (case, default port).
   */
  allowedHosts?: readonly string[]
  /** With a function `target` and without `allowedHosts`, accepts any host (unsafe; default `false` = 403). */
  allowAnyHost?: boolean
  /**
   * Upstream client. `'auto'` (default) uses `node:http`/`node:https` with a shared
   * keep-alive agent on Node (undici `fetch` costs far more per request there) and
   * `fetch` on Bun/Deno. `'fetch'` and `'node'` force one of them, except that Node
   * never uses `fetch` for an `https` target that is sent another `Host`: there `fetch`
   * checks the certificate against that `Host`.
   */
  transport?: ProxyTransport
}

/** Complete target. */
export interface ProxyTarget extends ProxyOptions {
  /** Proxy destination (fixed or resolved per request). */
  target: ProxyTargetValue
}

/** Plugin configuration. */
export interface HttpProxyConfig {
  /** Prefix -> target. The longest prefix wins; it only matches on a segment boundary. */
  routes?: Record<string, string | ProxyTarget>
  /** Defaults applied to every target (routes and `.proxy()`). */
  defaults?: ProxyOptions
}

/** Upstream client used by the proxy (see `ProxyOptions.transport`). */
export type ProxyTransport = 'auto' | 'fetch' | 'node'

/** Union of the proxy error codes. */
export type ProxyErrorCode = 'PROXY_BAD_GATEWAY' | 'PROXY_GATEWAY_TIMEOUT' | 'PROXY_FORBIDDEN_TARGET' | 'PROXY_BODY_CONSUMED' | 'PAYLOAD_TOO_LARGE'
