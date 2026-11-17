import { createHash } from 'node:crypto'
import { errorBody, type AsterResponse } from '@asterflow/response'
import type {
  OpenAPIObject,
  OpenApiConfig,
  OpenApiHeaders,
  OpenApiLogger,
  OpenApiRequestLike,
  OpenApiRouteSource,
  ResolvedOpenApiOptions
} from '../types/openapi'
import { OpenApiBuilder } from './OpenApiBuilder'
import { OpenApiOptions } from './OpenApiOptions'
import { ScalarPage } from './ScalarPage'

/** O que o serviço precisa do app: só a lista de rotas. */
export interface OpenApiRouteProvider {
  routes(): readonly OpenApiRouteSource[]
}

type Endpoint = 'json' | 'docs'

/**
 * Contexto do plugin como o `onRequest` o vê: a config do usuário mais o
 * serviço, guardado (não enumerável) em `OpenApiService.CONTEXT_KEY`.
 */
export type OpenApiContext = OpenApiConfig & { readonly [OpenApiService.CONTEXT_KEY]?: OpenApiService }

type Authorize = NonNullable<ResolvedOpenApiOptions['authorize']>

/** Corpo já serializado de um endpoint, com o ETag correspondente. */
interface Payload {
  body: string
  etag: string
  length: number
}

/**
 * Documento de um app (`app.openapi`): criado no `app.use()`, gerado sob
 * demanda no primeiro acesso, cacheado e reconstruído quando o número de rotas
 * muda. Também responde `GET/HEAD <jsonPath>` e `<docsPath>` no `onRequest`.
 */
export class OpenApiService {
  /**
   * Chave (não enumerável) do serviço no contexto do plugin, lida pelo hook
   * `onRequest`. Não enumerável: o core não a copia para o contexto dos handlers.
   * @internal
   */
  static readonly CONTEXT_KEY: unique symbol = Symbol('asterflow.openapi.service')

  readonly options: ResolvedOpenApiOptions
  /** Pathname servido (com e sem barra final) → endpoint. */
  readonly #endpoints = new Map<string, Endpoint>()
  /** Paths atendidos pelo plugin: rotas reais neles ficam inacessíveis via GET/HEAD. */
  readonly #reserved: string[] = []
  readonly #specUrl?: string
  readonly #page?: ScalarPage
  /** Nonce fixo da config (já validado), ou `undefined`. */
  readonly #fixedNonce?: string
  #document?: OpenAPIObject
  /** Erro do último build: repetido (sem reconstruir) até as rotas mudarem ou `invalidate()`. */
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

  /** Cria o serviço do app e o guarda (não enumerável) no contexto do plugin. */
  static attach(app: OpenApiRouteProvider, context: OpenApiContext, logger: OpenApiLogger): OpenApiService {
    const service = new OpenApiService(app, context, logger)
    Object.defineProperty(context, OpenApiService.CONTEXT_KEY, { value: service, configurable: true })
    return service
  }

  /** Serviço guardado no contexto por `attach()`, se houver. */
  static from(context: OpenApiContext): OpenApiService | undefined {
    return context[OpenApiService.CONTEXT_KEY]
  }

  /**
   * Documento atual (cópia: alterá-la não afeta o cache). O cache é invalidado
   * pelo número de rotas (o `routes()` do core só cresce): adicionar rotas
   * reconstrói o documento, mas alterar uma rota já registrada (ex.: seu
   * `extensions.openapi`) só aparece depois de `invalidate()`.
   */
  document(): OpenAPIObject {
    return structuredClone(this.#current())
  }

  #current(): OpenAPIObject {
    const routes = this.app.routes()
    const stale = routes.length !== this.#routeCount
    if (this.#document && !stale) return this.#document
    // Um build que falhou não roda de novo a cada requisição.
    if (this.#failure && !stale) throw this.#failure.error
    this.#routeCount = routes.length
    this.#json = undefined
    try {
      this.#document = new OpenApiBuilder(this.options, this.logger).build(routes, this.options.enabled ? this.#reserved : [])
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

  /** Documento serializado (cacheado junto com o documento). */
  toJSON(): string {
    return this.#jsonPayload().body
  }

  #jsonPayload(): Payload {
    const document = this.#current()
    this.#json ??= OpenApiService.#payload(JSON.stringify(document))
    return this.#json
  }

  /** Força a reconstrução na próxima leitura. */
  invalidate(): void {
    this.#document = undefined
    this.#failure = undefined
    this.#json = undefined
  }

  /**
   * HTML da UI de docs. Sem `nonce` (ou com o nonce fixo da config) o HTML é
   * cacheado; outro nonce gera um HTML novo, fora do cache. Lança se a página
   * estiver desativada (sem `jsonPath` nem `docs.specUrl`) ou se o nonce não
   * seguir a gramática `base64-value` da CSP (`TypeError`).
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

  /** Fonte CSP `'sha256-...'` do script inline da página, para CSP por hash. */
  cspHash(): string {
    return this.#requirePage().inlineHash
  }

  /**
   * `Content-Security-Policy` padrão da página: só restringe scripts, objetos
   * e `<base>`. As fontes fixas vêm prontas do `ScalarPage`; só o nonce muda.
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

  /** Nonce desta resposta: o da função (validado; inválido é descartado com aviso) ou o fixo. */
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
   * Responde o JSON ou a UI; `undefined` deixa a requisição seguir o
   * roteamento normal. A busca pelo pathname vem antes de qualquer outro
   * trabalho, então requisições comuns custam um `Map.get`.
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
    // HEAD (RFC 9110 §9.3.2): mesmo status, sem corpo.
    if (head) return OpenApiService.#empty(response, 403, 'application/json')
    return response.forbidden(errorBody(403, 'OPENAPI_FORBIDDEN', 'Access to the API documentation is not allowed'))
  }

  /** Aplica cabeçalhos na resposta; `false` remove o padrão (não envia). */
  static #applyHeaders(response: AsterResponse, headers: OpenApiHeaders): void {
    for (const [name, value] of Object.entries(headers)) {
      if (value !== false) response.setHeader(name, value)
    }
  }

  /** Resposta sem corpo: um `Blob` vazio sai como corpo nulo em todos os transportes. */
  static #empty(response: AsterResponse, status: number, contentType: string | undefined, length?: number): AsterResponse {
    // Cast: o mapa de status do @asterflow/response não tem 304/403 sem corpo (pedido de core: `notModified()`).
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
      // Nonce por requisição: HTML único, sem ETag (nunca casaria) e `no-store`
      // (CSP3 §8.2: uma cópia guardada reutilizaria o nonce).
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
    // HEAD: mesmos cabeçalhos do GET (inclusive o tamanho), corpo vazio em qualquer adapter.
    if (head) return OpenApiService.#empty(response, 200, contentType, payload.length)
    return response.status(200).send(payload.body)
  }

  /** `If-None-Match` (RFC 9110 §13.1.2): lista de ETags, `W/` fraco ou `*`. */
  static #matches(header: string | undefined, etag: string): boolean {
    if (header === undefined) return false
    return header.split(',').some((candidate) => {
      const value = candidate.trim()
      return value === '*' || value === etag || value === `W/${etag}`
    })
  }
}
