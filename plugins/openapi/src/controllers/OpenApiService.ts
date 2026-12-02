import { createHash } from 'node:crypto'
import { HttpErrorBody, type AsterResponse } from '@asterflow/response'
import type {
  OpenAPIObject,
  OpenApiConfig,
  OpenApiHeaders,
  OpenApiLogger,
  OpenApiRequestLike,
  ResolvedOpenApiOptions
} from '../types/openapi'
import type { Authorize, Endpoint, OpenApiContext, OpenApiRouteProvider, Payload } from '../types/openapiService'
import { OpenApiBuilder } from './OpenApiBuilder'
import { OpenApiOptions } from './OpenApiOptions'
import { ScalarPage } from './ScalarPage'

/**
 * Document of an app (`app.openapi`): created on `app.use()`, generated on
 * demand on first access, cached and rebuilt when the number of routes
 * changes. It also answers `GET/HEAD <jsonPath>` and `<docsPath>` in `onRequest`.
 */
export class OpenApiService {
  /** Header of the token of the `@asterflow/csrf` installed in the app (the default becomes `X-CSRF-Token`), or `undefined`. */
  #globalCsrfHeader(): string | undefined {
    const csrf = this.app.plugin?.('csrf')
    if (csrf === undefined) return undefined
    const header = typeof csrf.header === 'string' ? csrf.header : OpenApiBuilder.CSRF_HEADER
    return header.toLowerCase() === OpenApiBuilder.CSRF_HEADER.toLowerCase() ? OpenApiBuilder.CSRF_HEADER : header
  }

  /**
   * (Non-enumerable) key of the service in the plugin context, read by the
   * `onRequest` hook. Non-enumerable: the core does not copy it into the handler context.
   * @internal
   */
  static readonly CONTEXT_KEY: unique symbol = Symbol('asterflow.openapi.service')

  readonly options: ResolvedOpenApiOptions
  /** Served pathname (with and without a trailing slash) → endpoint. */
  readonly #endpoints = new Map<string, Endpoint>()
  /** Paths served by the plugin: real routes there become unreachable through GET/HEAD. */
  readonly #reserved: string[] = []
  readonly #specUrl?: string
  readonly #page?: ScalarPage
  /** Fixed nonce from the config (already validated), or `undefined`. */
  readonly #fixedNonce?: string
  #document?: OpenAPIObject
  /** Error of the last build: repeated (without rebuilding) until the routes change or `invalidate()`. */
  #failure?: { error: unknown }
  #json?: Payload
  #html?: Payload
  #routeCount = -1

  constructor(readonly app: OpenApiRouteProvider, config: OpenApiConfig, readonly logger: OpenApiLogger) {
    this.options = OpenApiOptions.resolve(config)
    const { jsonPath, docsPath, docs } = this.options
    this.#specUrl = docs.specUrl ?? (jsonPath === false ? undefined : jsonPath)

    if (jsonPath !== false) this.#serve(jsonPath, 'json')
    if (docsPath !== false) {
      if (this.#specUrl === undefined) {
        this.logger.warn('OpenAPI docs page disabled: jsonPath is false and docs.specUrl is not set', { Path: docsPath })
      } else if (docsPath === jsonPath) {
        this.logger.warn('OpenAPI docs page disabled: docsPath is the same as jsonPath', { Path: docsPath })
      } else {
        this.#serve(docsPath, 'docs')
        this.#page = new ScalarPage({ title: docs.title, cdn: docs.cdn, specUrl: this.#specUrl, integrity: docs.integrity, configuration: docs.configuration })
      }
    }
    for (const path of [jsonPath, docsPath]) {
      if (path === '/') this.logger.warn('An OpenAPI endpoint is served at `/` and shadows the root route', { Path: path })
    }
    if (config.docs?.cdn !== undefined && config.docs.integrity === undefined) {
      this.logger.warn('docs.cdn is set without docs.integrity: the Scalar script is loaded without Subresource Integrity', { Cdn: config.docs.cdn })
    }
    if (typeof docs.nonce === 'string' && !ScalarPage.isValidNonce(docs.nonce)) {
      this.logger.warn('docs.nonce is not a valid CSP nonce (base64 characters only); it was ignored')
    } else if (typeof docs.nonce === 'string') {
      this.logger.warn('docs.nonce is a fixed string: a CSP nonce must be unique per response; pass a function instead')
      this.#fixedNonce = docs.nonce
    }
  }

  #serve(path: string, endpoint: Endpoint): void {
    this.#reserved.push(path)
    this.#endpoints.set(path, endpoint)
    this.#endpoints.set(path === '/' ? path : `${path}/`, endpoint)
  }

  /** Creates the app service and keeps it (non-enumerable) in the plugin context. */
  static attach(app: OpenApiRouteProvider, context: OpenApiContext, logger: OpenApiLogger): OpenApiService {
    const service = new OpenApiService(app, context, logger)
    Object.defineProperty(context, OpenApiService.CONTEXT_KEY, { value: service, configurable: true })
    return service
  }

  /** Service kept in the context by `attach()`, if any. */
  static from(context: OpenApiContext): OpenApiService | undefined {
    return context[OpenApiService.CONTEXT_KEY]
  }

  /**
   * Current document (a copy: changing it does not affect the cache). The cache is invalidated
   * by the number of routes (the core `routes()` only grows): adding routes
   * rebuilds the document, but changing an already registered route (e.g. its
   * `extensions.openapi`) only shows up after `invalidate()`.
   */
  document(): OpenAPIObject {
    return structuredClone(this.#current())
  }

  #current(): OpenAPIObject {
    const routes = this.app.routes()
    const stale = routes.length !== this.#routeCount
    if (this.#document && !stale) return this.#document
    // A build that failed does not run again on every request.
    if (this.#failure && !stale) throw this.#failure.error
    this.#routeCount = routes.length
    this.#json = undefined
    try {
      this.#document = new OpenApiBuilder(this.options, this.logger, this.#globalCsrfHeader()).build(routes, this.options.enabled ? this.#reserved : [])
    } catch (error) {
      this.#document = undefined
      this.#failure = { error }
      this.logger.warn('OpenAPI document build failed; cached until routes change or invalidate()', { Reason: String(error) })
      throw error
    }
    this.#failure = undefined
    this.logger.debug('OpenAPI document built', { Routes: routes.length, Paths: Object.keys(this.#document.paths).length })
    return this.#document
  }

  /** Serialized document (cached together with the document). */
  toJSON(): string {
    return this.#jsonPayload().body
  }

  #jsonPayload(): Payload {
    const document = this.#current()
    this.#json ??= OpenApiService.#payload(JSON.stringify(document))
    return this.#json
  }

  /** Forces the rebuild on the next read. */
  invalidate(): void {
    this.#document = undefined
    this.#failure = undefined
    this.#json = undefined
  }

  /**
   * HTML of the docs UI. Without `nonce` (or with the fixed config nonce) the HTML is
   * cached; another nonce produces a new HTML, outside the cache. Throws if the page
   * is disabled (no `jsonPath` and no `docs.specUrl`) or if the nonce does not
   * follow the CSP `base64-value` grammar (`TypeError`).
   */
  html(nonce?: string): string {
    const page = this.#requirePage()
    if (nonce === undefined || nonce === this.#fixedNonce) return this.#cachedHtml(page).body
    return page.render(OpenApiService.#checkNonce(nonce))
  }

  #cachedHtml(page: ScalarPage): Payload {
    this.#html ??= OpenApiService.#payload(page.render(this.#fixedNonce))
    return this.#html
  }

  /** CSP source `'sha256-...'` of the page inline script, for hash-based CSP. */
  cspHash(): string {
    return this.#requirePage().inlineHash
  }

  /**
   * Default `Content-Security-Policy` of the page: it only restricts scripts, objects
   * and `<base>`. The fixed sources come ready from `ScalarPage`; only the nonce changes.
   */
  contentSecurityPolicy(nonce?: string): string {
    const sources = this.#requirePage().scriptSources
    const extra = nonce === undefined ? '' : ` 'nonce-${OpenApiService.#checkNonce(nonce)}'`
    return `script-src ${sources}${extra}; object-src 'none'; base-uri 'none'`
  }

  static #checkNonce(nonce: string): string {
    if (!ScalarPage.isValidNonce(nonce)) throw new TypeError('Invalid CSP nonce: use base64 characters only (A-Z a-z 0-9 + / _ -, optional = padding)')
    return nonce
  }

  /** Nonce of this response: the function one (validated; an invalid one is dropped with a warning) or the fixed one. */
  #requestNonce(request: OpenApiRequestLike): string | undefined {
    const { nonce } = this.options.docs
    if (typeof nonce !== 'function') return this.#fixedNonce
    const value = nonce(request)
    if (ScalarPage.isValidNonce(value)) return value
    this.logger.warn('docs.nonce returned an invalid CSP nonce (base64 characters only); the page was sent without it')
    return undefined
  }

  #requirePage(): ScalarPage {
    if (!this.#page) throw new Error('OpenAPI docs page is disabled (docsPath is false, equals jsonPath, or there is no spec URL)')
    return this.#page
  }

  static #body(body: string): Omit<Payload, 'etag'> {
    return { body, length: Buffer.byteLength(body) }
  }

  static #payload(body: string): Payload {
    return { ...OpenApiService.#body(body), etag: `"${createHash('sha1').update(body).digest('base64url')}"` }
  }

  /**
   * Answers the JSON or the UI; `undefined` lets the request go on to normal
   * routing. The pathname lookup comes before any other
   * work, so ordinary requests cost one `Map.get`.
   */
  handle(request: OpenApiRequestLike, response: AsterResponse): AsterResponse | Promise<AsterResponse> | undefined {
    const endpoint = this.#endpoints.get(request.url.getPathname())
    if (endpoint === undefined || !this.options.enabled) return undefined
    const method = request.getMethod().toUpperCase()
    const head = method === 'HEAD'
    if (!head && method !== 'GET') return undefined
    const { authorize } = this.options
    if (!authorize) return this.#respond(endpoint, request, response, head)
    return this.#authorized(authorize, endpoint, request, response, head)
  }

  async #authorized(authorize: Authorize, endpoint: Endpoint, request: OpenApiRequestLike, response: AsterResponse, head: boolean): Promise<AsterResponse> {
    const verdict = await authorize(request, response)
    if (verdict === true) return this.#respond(endpoint, request, response, head)
    if (verdict !== false) return verdict
    const denied: OpenApiHeaders = { ...OpenApiOptions.DEFAULT_HEADERS, 'Cache-Control': 'no-store', ...this.options.headers }
    OpenApiService.#applyHeaders(response, denied)
    // HEAD (RFC 9110 §9.3.2): same status, no body.
    if (head) return OpenApiService.#empty(response, 403, 'application/json')
    return response.forbidden(HttpErrorBody.create(403, 'OPENAPI_FORBIDDEN', 'Access to the API documentation is not allowed'))
  }

  /** Applies headers on the response; `false` removes the default one (does not send it). */
  static #applyHeaders(response: AsterResponse, headers: OpenApiHeaders): void {
    for (const [name, value] of Object.entries(headers)) {
      if (value !== false) response.setHeader(name, value)
    }
  }

  /** Response without a body: an empty `Blob` goes out as a null body on every transport. */
  static #empty(response: AsterResponse, status: number, contentType: string | undefined, length?: number): AsterResponse {
    // Cast: the @asterflow/response status map has no bodiless 304/403 (core request: `notModified()`).
    return response.status(status as 200).stream(new Blob([]), { contentType, length })
  }

  #respond(endpoint: Endpoint, request: OpenApiRequestLike, response: AsterResponse, head: boolean): AsterResponse {
    const { headers, docs } = this.options
    let payload: Payload
    let extra: OpenApiHeaders
    if (endpoint === 'json') {
      payload = this.#jsonPayload()
      extra = { 'Content-Type': 'application/json; charset=utf-8', ...OpenApiOptions.DEFAULT_HEADERS, ETag: payload.etag, ...headers }
    } else {
      const page = this.#requirePage()
      const nonce = this.#requestNonce(request)
      // Per-request nonce: unique HTML, no ETag (it would never match) and `no-store`
      // (CSP3 §8.2: a stored copy would reuse the nonce).
      const fresh = typeof docs.nonce === 'function'
      payload = fresh ? { ...OpenApiService.#body(page.render(nonce)), etag: '' } : this.#cachedHtml(page)
      extra = {
        'Content-Type': 'text/html; charset=utf-8',
        ...OpenApiOptions.DEFAULT_HEADERS,
        ...fresh && { 'Cache-Control': 'no-store' },
        ...OpenApiOptions.DEFAULT_DOCS_HEADERS,
        'Content-Security-Policy': this.contentSecurityPolicy(nonce),
        ...!fresh && { ETag: payload.etag },
        ...headers,
        ...docs.headers
      }
    }

    OpenApiService.#applyHeaders(response, extra)
    const contentType = response.getHeader('Content-Type')
    if (payload.etag !== '' && extra.ETag === payload.etag && OpenApiService.#matches(request.getHeaders()['if-none-match'], payload.etag)) {
      return OpenApiService.#empty(response, 304, contentType)
    }
    // HEAD: same headers as the GET (including the size), empty body on every adapter.
    if (head) return OpenApiService.#empty(response, 200, contentType, payload.length)
    return response.status(200).send(payload.body)
  }

  /** `If-None-Match` (RFC 9110 §13.1.2): list of ETags, weak `W/` or `*`. */
  static #matches(header: string | undefined, etag: string): boolean {
    if (header === undefined) return false
    return header.split(',').some((candidate) => {
      const value = candidate.trim()
      return value === '*' || value === etag || value === `W/${etag}`
    })
  }
}
