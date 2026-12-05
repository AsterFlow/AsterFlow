import { BodyTooLargeError } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import type { FetchErrorCause, ResolvedTarget } from '../types/httpProxy'
import type { ProxyContext, ProxyLogger, ProxyRequest, ProxyTarget } from '../types/proxy'
import type { ProxyRoute } from '../types/proxyRouter'
import type { Upstream, UpstreamRequest } from '../types/upstream'
import { ClientAbort } from './ClientAbort'
import { ForwardedHeaders } from './ForwardedHeaders'
import { HopByHop } from './HopByHop'
import { NodeTransport } from './NodeTransport'
import { ProxyError, ProxyErrorCodes } from './ProxyError'
import { deadline } from './deadline'

/** Shared no-op (silent logger and ignored `cancel()` failures). */
const NOOP = (): void => {}
const SILENT: ProxyLogger = { debug: NOOP, warn: NOOP, error: NOOP }
const NO_BODY_METHODS = new Set(['GET', 'HEAD'])
/** Headers `fetch` refuses or recomputes, plus `accept-encoding` (always replaced by `identity`). */
const REQUEST_DROP: ReadonlySet<string> = new Set(['content-length', 'expect', 'host', 'accept-encoding'])

/** Forwards a request to an upstream, streaming in both directions. */
export class HttpProxy {
  /** `.`/`..` segment (raw or `%2e`); shared with `ProxyRouter`. */
  static readonly DOT_SEGMENT = /(^|\/)(\.|%2e){1,2}(\/|$)/i
  /** Same as `DOT_SEGMENT`, but also with `\\` (the `pathname` setter treats it as `/`). */
  static readonly DOT_SEGMENT_ANY = /(^|[/\\])(\.|%2e){1,2}([/\\]|$)/i
  /** `rewrite` as a map, compiled once. */
  private readonly rules: ReadonlyArray<readonly [RegExp, string]>
  /** Already validated fixed target, or the function evaluated per request. */
  private readonly resolved: ResolvedTarget
  /** Upstream client chosen once from `options.transport`. */
  private readonly send: (input: UpstreamRequest) => Promise<Upstream>

  constructor(readonly options: ProxyTarget, readonly logger: ProxyLogger = SILENT) {
    const { rewrite, target } = options
    this.rules = typeof rewrite === 'object' ? Object.entries(rewrite).map(([pattern, replacement]) => [new RegExp(pattern), replacement] as const) : []
    // An invalid fixed target (or invalid regex above) throws here: with the router
    // built in `beforeInitialize`, the error comes out on `listen()`.
    this.resolved = typeof target === 'function' ? { kind: 'dynamic', fn: target } : { kind: 'fixed', value: HttpProxy.fixedTarget(target) }
    const transport = options.transport ?? 'auto'
    this.send = transport === 'node' || (transport === 'auto' && NodeTransport.isNode) ? NodeTransport.send : HttpProxy.viaFetch
  }

  /** A fixed target is configuration: a plain error (no 502/403 status, which only apply per request). */
  static fixedTarget(target: string | URL | undefined): URL {
    try {
      return HttpProxy.parseTarget(target ?? '')
    } catch (cause) {
      if (target === undefined) throw new Error('Invalid proxy target: "target" is missing', { cause })
      const text = String(target)
      // `localhost:3000` parses as the scheme `localhost:`; `api.internal` does not parse at all.
      const hint = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) || !URL.canParse(`http://${text}`) ? '' : `. Did you mean "http://${text}"?`
      throw new Error(`Invalid proxy target "${text}": it must be an absolute http:// or https:// URL${hint}`, { cause })
    }
  }

  /** Prefix routes remove the prefix (default `true`). */
  get stripPrefix(): boolean {
    return this.options.stripPrefix !== false
  }

  /** http(s) `URL` of the target, without a trailing slash in the base path; invalid becomes 502, another protocol 403. */
  static parseTarget(value: string | URL): URL {
    let url: URL
    try {
      url = new URL(String(value))
    } catch (cause) {
      throw new ProxyError(502, ProxyErrorCodes.BAD_GATEWAY, 'Invalid proxy target', undefined, { cause })
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new ProxyError(403, ProxyErrorCodes.FORBIDDEN_TARGET, `Proxy target protocol not allowed: ${url.protocol}`)
    }
    url.pathname = url.pathname.replace(/\/+$/, '')
    return url
  }

  /** Base path of the target, without a trailing slash (`''` at the root). */
  static basePath(target: URL): string {
    return target.pathname === '/' ? '' : target.pathname
  }

  /**
   * Resolves the target. A fixed target is validated in the constructor; a function is evaluated per
   * request and needs `allowedHosts` (or `allowAnyHost: true`): 403.
   */
  resolveTarget(request: ProxyRequest): URL {
    const { resolved } = this
    if (resolved.kind === 'fixed') return resolved.value
    const { allowedHosts, allowAnyHost } = this.options
    const url = HttpProxy.parseTarget(resolved.fn(request))
    if (allowAnyHost === true && allowedHosts === undefined) return url
    if (!allowedHosts?.some((entry) => HttpProxy.hostMatches(entry, url))) {
      throw new ProxyError(403, ProxyErrorCodes.FORBIDDEN_TARGET, `Proxy target host not allowed: ${url.host}`)
    }
    return url
  }

  /** `host` matches any port; `host:port` matches the port (the protocol default is normalized). */
  static hostMatches(entry: string, url: URL): boolean {
    let allowed: URL
    try {
      allowed = new URL(`${url.protocol}//${entry}`)
    } catch {
      return false
    }
    return /:\d+$/.test(entry) ? allowed.host === url.host : allowed.hostname === url.hostname
  }

  /** Applies `rewrite` to the path. */
  rewritePath(path: string, request: ProxyRequest): string {
    const { rewrite } = this.options
    if (typeof rewrite === 'function') return rewrite(path, request)
    for (const [regex, replacement] of this.rules) {
      if (regex.test(path)) return path.replace(regex, replacement)
    }
    return path
  }

  /**
   * Final URL: target origin + base path + rewritten path + original query.
   * The path is assigned to `pathname` (never concatenated to the origin), so
   * `//evil.com` or an absolute URL do not change the host; a rewritten path with
   * `.`/`..` segments (raw or `%2e`) becomes 403, because it would leave the scope.
   */
  buildUrl(request: ProxyRequest, target: URL, route: ProxyRoute): URL {
    const base = HttpProxy.basePath(target)
    const path = this.rewritePath(route.rest, request)
    if (HttpProxy.DOT_SEGMENT_ANY.test(path)) throw new ProxyError(403, ProxyErrorCodes.FORBIDDEN_TARGET, 'Proxy path escapes the target')
    const url = new URL(target.origin)
    url.pathname = `${base}${path.startsWith('/') || path === '' ? '' : '/'}${path}` || '/'
    url.search = route.search ?? ''
    return url
  }

  /**
   * Origin the client used (`https://app.example`): the socket protocol and the
   * `Host` header or, with `trustForwarded`, what the proxy in front of the app reported.
   *
   * @returns `undefined` without a valid host.
   */
  clientOrigin(request: ProxyRequest): URL | undefined {
    const origin = request.getOrigin({ trustProxy: this.options.trustForwarded === true })
    return origin === undefined ? undefined : new URL(origin)
  }

  /**
   * Headers for the upstream: without hop-by-hop, with forwarding and `Host`.
   * Built in one pass: dropped names (hop-by-hop, `Connection`-listed, framing,
   * untrusted forwarding) are skipped while copying instead of set-then-deleted.
   */
  requestHeaders(request: ProxyRequest, target: URL, client: URL | undefined = this.clientOrigin(request)): Headers {
    const raw: Record<string, unknown> = request.getHeaders()
    const trustForwarded = this.options.trustForwarded === true
    let listed: string[] | undefined
    for (const name in raw) {
      if (name.toLowerCase() !== 'connection') continue
      const value = raw[name]
      listed = HopByHop.listed(typeof value === 'string' ? value : Array.isArray(value) ? value.join(',') : undefined)
    }
    const headers = new Headers()
    for (const name in raw) {
      const lower = name.toLowerCase()
      if (HopByHop.isHopByHop(lower) || REQUEST_DROP.has(lower) || listed?.includes(lower) === true) continue
      if (!trustForwarded && ForwardedHeaders.isForwarded(lower)) continue
      const value = raw[name]
      // Repeated fields (RFC 9110 §5.3) may arrive as an array.
      if (typeof value === 'string') headers.append(lower, value)
      else if (Array.isArray(value)) for (const item of value as unknown[]) if (typeof item === 'string') headers.append(lower, item)
    }
    // Both transports decompress: asking for `identity` avoids the round trip.
    headers.set('accept-encoding', 'identity')

    const info = { ip: request.getIp(), proto: client?.protocol.slice(0, -1), host: client?.host }
    if (this.options.xForwarded !== false) ForwardedHeaders.applyXForwarded(headers, info)
    if (this.options.forwarded) ForwardedHeaders.applyForwarded(headers, info)
    if (this.options.via) headers.append('via', `1.1 ${this.options.via}`)
    const host = this.options.changeOrigin ? target.host : request.getHeaders().host
    if (host !== undefined) headers.set('host', host)
    return headers
  }

  /**
   * Body for the upstream: the raw stream; if another plugin already consumed it, the
   * `getBody()` in the right format. `FormData`/`URLSearchParams` go as they are
   * (`fetch` sets the `Content-Type`/boundary); an object only becomes JSON if the
   * `Content-Type` is JSON or absent, otherwise 500 instead of a swapped body.
   */
  async requestBody(request: ProxyRequest, headers: Headers): Promise<RequestInit['body']> {
    if (NO_BODY_METHODS.has(request.getMethod().toUpperCase())) return undefined
    // Without a body there is nothing to read: the parsed body of an empty request may be `{}`.
    if (!HttpProxy.declaresBody(request)) return undefined
    const stream = request.getBodyStream({ maxBytes: this.options.maxBodyBytes })
    if (stream) return stream
    const body: unknown = await request.getBody()
    if (body === undefined || body === null) return undefined
    if (typeof body === 'string' || body instanceof ArrayBuffer || ArrayBuffer.isView(body) || body instanceof Blob) return body as RequestInit['body']
    if (body instanceof FormData || body instanceof URLSearchParams) {
      headers.delete('content-type')
      return body
    }
    const type = headers.get('content-type')
    if (type !== null && !/[/+]json\b/i.test(type)) {
      throw new ProxyError(500, ProxyErrorCodes.BODY_CONSUMED, 'Request body already consumed and cannot be re-encoded', { contentType: type })
    }
    if (type === null) headers.set('content-type', 'application/json')
    return JSON.stringify(body)
  }

  /**
   * `true` when the client sent a body: without `Transfer-Encoding` and with no
   * (or a zero) `Content-Length` there is none (RFC 9112 §6.3), even if the adapter
   * has a stream to offer.
   */
  static declaresBody(request: ProxyRequest): boolean {
    const headers = request.getHeaders()
    return headers['transfer-encoding'] !== undefined || (headers['content-length'] ?? '0') !== '0'
  }

  /**
   * `Location` on the target -> client URL + removed prefix. Accepts an
   * absolute URL on the target origin or an absolute path (`/x`, not `//x`); outside the
   * base path, another origin or invalid stays as it is. An absolute path
   * stays relative (no origin).
   */
  rewriteLocation(value: string, target: URL, client: URL | undefined, route: ProxyRoute): string {
    const relative = value.startsWith('/') && !value.startsWith('//')
    let location: URL
    try {
      location = new URL(value, relative ? target.origin : undefined)
    } catch {
      return value
    }
    const base = HttpProxy.basePath(target)
    if (location.origin !== target.origin || (!relative && client === undefined)) return value
    if (base !== '' && location.pathname !== base && !location.pathname.startsWith(`${base}/`)) return value
    const prefix = route.prefix === '/' ? '' : route.prefix ?? ''
    const path = `${prefix}${location.pathname.slice(base.length)}${location.search}${location.hash}`
    return relative ? path || '/' : `${client!.origin}${path}`
  }

  /** Forwards `request` and writes the upstream response into `response`. */
  async forward(request: ProxyRequest, response: AsterResponse, route: ProxyRoute): Promise<AsterResponse> {
    try {
      return await this.run(request, response, route)
    } catch (error) {
      if (error instanceof ClientAbort) {
        // Nobody reads this response: no error body and no error log. The 499
        // (nginx convention) only shows up in server-side logs/metrics.
        this.logger.debug('Proxy request aborted by the client', { Path: request.getTarget() })
        return response.status(499)
      }
      const proxyError = HttpProxy.toProxyError(error)
      if (proxyError.status === 413) {
        this.logger.debug('Request body over the limit', { Path: request.getTarget() })
        // The rest of the upload is not read: the connection cannot be reused.
        return proxyError.toResponse(response.setHeader('Connection', 'close'))
      }
      this.logger.error('Proxy request failed', proxyError.cause ?? proxyError, { Code: proxyError.code, Path: request.getTarget() })
      return proxyError.toResponse(response)
    }
  }

  /**
   * Error answered to the client: a body over `maxBodyBytes` (it fails the upload stream, so it
   * arrives as the cause of the transport error) is a 413; anything unknown is a 502.
   */
  static toProxyError(error: unknown): ProxyError {
    for (let current: unknown = error; current instanceof Error; current = current.cause) {
      if (!BodyTooLargeError.is(current)) continue
      return new ProxyError(413, ProxyErrorCodes.PAYLOAD_TOO_LARGE, `Request body exceeds the limit of ${current.limit} bytes`, { limit: current.limit }, { cause: error })
    }
    return error instanceof ProxyError ? error : new ProxyError(502, ProxyErrorCodes.BAD_GATEWAY, 'Proxy failed', undefined, { cause: error })
  }

  private async run(request: ProxyRequest, response: AsterResponse, route: ProxyRoute): Promise<AsterResponse> {
    const clientSignal = request.signal
    if (clientSignal.aborted) throw new ClientAbort()
    const target = this.resolveTarget(request)
    const url = this.buildUrl(request, target, route)
    const client = this.clientOrigin(request)
    const context: ProxyContext = { request, url, target, prefix: route.prefix }

    let headers = this.requestHeaders(request, target, client)
    const rewrite = this.options.rewriteRequestHeaders
    // Without a hook the headers are already clean: no second sanitize pass.
    if (rewrite) headers = HttpProxy.sanitizeRequestHeaders(rewrite(headers, context) ?? headers)
    let body = await this.requestBody(request, headers)
    const length = HttpProxy.requestLength(request, body)
    if (length !== undefined) headers.set('content-length', length)

    const controller = new AbortController()
    let timedOut = false
    const abortOnTimeout = () => {
      timedOut = true
      controller.abort(new ProxyError(504, ProxyErrorCodes.GATEWAY_TIMEOUT, 'Upstream timed out'))
    }
    const headersTimer = deadline(this.options.timeout ?? 30_000, abortOnTimeout)
    headersTimer.start()
    // The transports report a failed upload as their own connection error: keep the real one.
    let uploadError: unknown
    if (body instanceof ReadableStream) body = headersTimer.watch(body, (error) => { uploadError = error })
    const totalTimer = this.options.proxyTimeout ? setTimeout(abortOnTimeout, this.options.proxyTimeout) : undefined
    const onClientAbort = () => controller.abort(new ClientAbort())
    clientSignal.addEventListener('abort', onClientAbort, { once: true })
    const finish = () => {
      headersTimer.stop()
      clearTimeout(totalTimer)
      clientSignal.removeEventListener('abort', onClientAbort)
    }

    const method = request.getMethod().toUpperCase()
    let upstream: Upstream
    try {
      upstream = await this.send({ url, method, headers, body, signal: controller.signal })
    } catch (failed) {
      finish()
      const cause = uploadError ?? failed
      if (clientSignal.aborted) throw new ClientAbort()
      if (timedOut) throw new ProxyError(504, ProxyErrorCodes.GATEWAY_TIMEOUT, 'Upstream timed out', undefined, { cause })
      const failure = cause as FetchErrorCause & { code?: unknown }
      // `fetch` nests the system error in `cause`; `node:http` rejects with it directly.
      const code = failure.cause?.code ?? failure.code
      throw new ProxyError(502, ProxyErrorCodes.BAD_GATEWAY, 'Upstream request failed', typeof code === 'string' ? { reason: code } : undefined, { cause })
    }
    headersTimer.stop()
    this.logger.debug('Proxied request', { Method: method, Upstream: url.href, Status: upstream.status })

    // Read before the hooks run: they cannot change the stream framing or type.
    const contentType = upstream.headers.get('content-type') ?? undefined
    let contentLength: number | undefined
    try {
      // `HEAD` and 304 announce the length of the body they stand for; 204 and 205 must not have one.
      contentLength = upstream.decoded || upstream.status === 204 || upstream.status === 205 ? undefined : HttpProxy.contentLength(upstream.headers)
      this.writeResponse(upstream, response, { ...context, status: upstream.status }, client, route)
    } catch (error) {
      finish()
      upstream.cancel()
      throw error
    }
    return response.stream(upstream.body(finish), {
      contentType,
      length: contentLength,
      // The upstream already answered: its headers do not wait for a body that may stay idle.
      immediate: true
    })
  }

  /** `fetch` transport (Bun/Deno, or `transport: 'fetch'`): the body goes through `relay`. */
  static async viaFetch(input: UpstreamRequest): Promise<Upstream> {
    // `fetch` takes the TLS name from the `Host` header, which the client chooses: Bun accepts
    // another one per request and Node does not, so Node uses its own client.
    const renamed = input.url.protocol === 'https:' && input.headers.get('host') !== null && input.headers.get('host') !== input.url.host
    if (renamed && NodeTransport.isNode) return NodeTransport.send(input)
    const response = await fetch(input.url, {
      method: input.method,
      headers: input.headers,
      body: input.body,
      redirect: 'manual',
      signal: input.signal,
      duplex: 'half',
      ...(renamed ? { tls: { serverName: NodeTransport.hostname(input.url) } } : {})
    } as RequestInit)
    const body = response.body
    return {
      status: response.status,
      // `fetch` headers are immutable: the proxy edits a copy.
      headers: new Headers(response.headers),
      decoded: HttpProxy.isDecoded(response.headers),
      body: (finish) => HttpProxy.relay(body, finish),
      cancel: () => {
        void body?.cancel().catch(NOOP)
      }
    }
  }

  private writeResponse(upstream: Upstream, response: AsterResponse, context: ProxyContext, client: URL | undefined, route: ProxyRoute): void {
    let headers = HopByHop.strip(upstream.headers)
    // The transport already decompressed: the original encoding and size no longer apply.
    if (upstream.decoded) headers.delete('content-encoding')
    headers.delete('content-length')
    if (this.options.rewriteLocation !== false) {
      for (const name of ['location', 'content-location']) {
        const value = headers.get(name)
        if (value) headers.set(name, this.rewriteLocation(value, context.target, client, route))
      }
    }
    headers = HttpProxy.sanitizeResponseHeaders(this.options.rewriteResponseHeaders?.(headers, context) ?? headers)

    response.status(upstream.status)
    for (const [name, value] of headers) {
      if (name === 'set-cookie' || name === 'content-type') continue
      response.setHeader(name, value)
    }
    // Each line as it came (RFC 6265 §4.1): repeated names with different `Path`
    // and lines without `=` are passed through unchanged.
    for (const line of headers.getSetCookie()) response.appendCookie(line)
  }

  /**
   * Reapplies the cleanup after `rewriteRequestHeaders`: hop-by-hop and framing always
   * belong to the proxy. Forwarding headers set by the hook stay.
   */
  static sanitizeRequestHeaders(headers: Headers): Headers {
    HopByHop.strip(headers)
    // `host` was already decided by the policy (`changeOrigin`) and can be replaced by the hook.
    headers.delete('content-length')
    headers.delete('expect')
    return headers
  }

  /** Reapplies the cleanup after `rewriteResponseHeaders`: framing (RFC 9112 §6.1) belongs to the core. */
  static sanitizeResponseHeaders(headers: Headers): Headers {
    HopByHop.strip(headers)
    headers.delete('content-length')
    headers.delete('transfer-encoding')
    return headers
  }

  /**
   * Client `Content-Length`, passed on only when the body is the raw stream
   * (same size): without it the transport frames it as chunked and upstreams that
   * require a length answer 411 (RFC 9112 §6.3).
   */
  static requestLength(request: ProxyRequest, body: RequestInit['body']): string | undefined {
    if (!(body instanceof ReadableStream)) return undefined
    // Transfer-Encoding prevails over Content-Length (RFC 9112 §6.1/§6.3): passing
    // the size with a chunked body would open a request smuggling hole.
    if (request.getHeaders()['transfer-encoding'] !== undefined) return undefined
    const value: unknown = request.getHeaders()['content-length']
    return typeof value === 'string' && /^\d+$/.test(value) ? value : undefined
  }

  /** `Content-Length` only if it is a single integer (`10, 10` or garbage become `undefined`). */
  static contentLength(headers: Headers): number | undefined {
    const value = headers.get('content-length')
    return value !== null && /^\d+$/.test(value) ? Number(value) : undefined
  }

  /** `fetch` decompresses gzip/deflate/br/zstd by itself; other encodings go through untouched. */
  static isDecoded(headers: Headers): boolean {
    return /\b(gzip|x-gzip|deflate|br|zstd)\b/i.test(headers.get('content-encoding') ?? '')
  }

  /**
   * Passes the upstream body on, calling `finish` at the end, on error or on
   * cancellation (the client left: the cancellation reaches `fetch`).
   */
  static relay(body: ReadableStream<Uint8Array> | null, finish: () => void): ReadableStream<Uint8Array> {
    if (!body) {
      finish()
      return new ReadableStream({ start: (controller) => controller.close() })
    }
    const reader = body.getReader()
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader.read()
          if (chunk.done) {
            finish()
            controller.close()
          } else {
            controller.enqueue(chunk.value)
          }
        } catch (error) {
          finish()
          controller.error(error)
        }
      },
      cancel(reason) {
        finish()
        return reader.cancel(reason)
      }
    })
  }
}
