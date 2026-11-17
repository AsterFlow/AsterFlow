import type { AsterResponse } from '@asterflow/response'
import { ProxyErrorCodes, type ProxyContext, type ProxyLogger, type ProxyRequest, type ProxyTarget } from '../types/proxy'
import { ClientAbort, ClientConnection } from './ClientConnection'
import { ForwardedHeaders } from './ForwardedHeaders'
import { HopByHop } from './HopByHop'
import { ProxyError } from './ProxyError'

/** Onde a requisição casou e o que vai ao upstream. */
export interface ProxyRoute {
  /** Prefixo removido do path (ausente quando nada foi removido). */
  prefix?: string
  /** Path enviado ao upstream antes da reescrita (normalizado, sem query). */
  rest: string
  /** Query original, com `?` (ou `''`). */
  search?: string
}

/** Não-op compartilhado (logger silencioso e falhas de `cancel()` ignoradas). */
const NOOP = (): void => {}
const SILENT: ProxyLogger = { debug: NOOP, warn: NOOP, error: NOOP }
const NO_BODY_METHODS = new Set(['GET', 'HEAD'])
/** Cabeçalhos que o `fetch` recusa ou recalcula. */
const REQUEST_DROP = ['content-length', 'expect', 'host']

/** Encaminha uma requisição a um upstream via `fetch`, em streaming nos dois sentidos. */
export class HttpProxy {
  /** Segmento `.`/`..` (cru ou `%2e`); compartilhado com `ProxyRouter`. */
  static readonly DOT_SEGMENT = /(^|\/)(\.|%2e){1,2}(\/|$)/i
  /** Igual a `DOT_SEGMENT`, mas também com `\\` (o setter de `pathname` o trata como `/`). */
  static readonly DOT_SEGMENT_ANY = /(^|[/\\])(\.|%2e){1,2}([/\\]|$)/i
  /** `rewrite` em mapa, compilado uma vez. */
  private readonly rules: ReadonlyArray<readonly [RegExp, string]>
  /** Alvo fixo já validado, ou a função avaliada por requisição. */
  private readonly resolved: { readonly kind: 'fixed', readonly value: URL } | { readonly kind: 'dynamic', readonly fn: (request: ProxyRequest) => string | URL }

  constructor(readonly options: ProxyTarget, readonly logger: ProxyLogger = SILENT) {
    const { rewrite, target } = options
    this.rules = typeof rewrite === 'object' ? Object.entries(rewrite).map(([pattern, replacement]) => [new RegExp(pattern), replacement] as const) : []
    // Alvo fixo inválido (ou regex inválida acima) lança aqui: com o router
    // montado no `beforeInitialize`, o erro sai no `listen()`.
    this.resolved = typeof target === 'function' ? { kind: 'dynamic', fn: target } : { kind: 'fixed', value: HttpProxy.fixedTarget(target) }
  }

  /** Alvo fixo é configuração: erro simples (sem status 502/403, que valem só por requisição). */
  static fixedTarget(target: string | URL): URL {
    try {
      return HttpProxy.parseTarget(target)
    } catch (cause) {
      throw new Error(`Invalid proxy target ${String(target)}: ${(cause as Error).message}`, { cause })
    }
  }

  /** Rotas por prefixo removem o prefixo (padrão `true`). */
  get stripPrefix(): boolean {
    return this.options.stripPrefix !== false
  }

  /** `URL` http(s) do alvo, sem barra final no base path; inválido vira 502, outro protocolo 403. */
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

  /** Base path do alvo, sem barra final (`''` na raiz). */
  static basePath(target: URL): string {
    return target.pathname === '/' ? '' : target.pathname
  }

  /**
   * Resolve o alvo. Alvo fixo é validado no construtor; função é avaliada por
   * requisição e precisa de `allowedHosts` (ou `allowAnyHost: true`): 403.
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

  /** `host` casa qualquer porta; `host:porta` casa a porta (a padrão do protocolo é normalizada). */
  static hostMatches(entry: string, url: URL): boolean {
    let allowed: URL
    try {
      allowed = new URL(`${url.protocol}//${entry}`)
    } catch {
      return false
    }
    return /:\d+$/.test(entry) ? allowed.host === url.host : allowed.hostname === url.hostname
  }

  /** Aplica `rewrite` ao path. */
  rewritePath(path: string, request: ProxyRequest): string {
    const { rewrite } = this.options
    if (typeof rewrite === 'function') return rewrite(path, request)
    for (const [regex, replacement] of this.rules) {
      if (regex.test(path)) return path.replace(regex, replacement)
    }
    return path
  }

  /**
   * URL final: origem do alvo + base path + path reescrito + query original.
   * O path é atribuído a `pathname` (nunca concatenado à origem), então
   * `//evil.com` ou uma URL absoluta não trocam o host; um path reescrito com
   * segmentos `.`/`..` (crus ou `%2e`) vira 403, porque sairia do escopo.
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

  /** Cabeçalhos para o upstream: sem hop-by-hop, com encaminhamento e `Host`. */
  requestHeaders(request: ProxyRequest, target: URL, client: ClientConnection): Headers {
    const headers = new Headers()
    for (const [name, value] of Object.entries<unknown>(request.getHeaders())) {
      // Campos repetidos (RFC 9110 §5.3) podem chegar como array.
      if (typeof value === 'string') headers.set(name, value)
      else if (Array.isArray(value)) for (const item of value as unknown[]) if (typeof item === 'string') headers.append(name, item)
    }
    HopByHop.strip(headers)
    for (const name of REQUEST_DROP) headers.delete(name)
    if (this.options.trustForwarded !== true) ForwardedHeaders.strip(headers)
    // O `fetch` descomprime sempre (sem passthrough cru): pedir `identity` evita recomprimir.
    headers.set('accept-encoding', 'identity')

    const info = { ip: request.getIp(), proto: client.protocol, host: client.host }
    if (this.options.xForwarded !== false) ForwardedHeaders.applyXForwarded(headers, info)
    if (this.options.forwarded) ForwardedHeaders.applyForwarded(headers, info)
    if (this.options.via) headers.append('via', `1.1 ${this.options.via}`)
    const host = this.options.changeOrigin ? target.host : info.host
    if (host !== undefined) headers.set('host', host)
    return headers
  }

  /**
   * Corpo para o upstream: o stream cru; se outro plugin já o consumiu, o
   * `getBody()` no formato certo. `FormData`/`URLSearchParams` vão como estão
   * (o `fetch` define o `Content-Type`/boundary); objeto só vira JSON se o
   * `Content-Type` for JSON ou ausente, senão 500 em vez de um corpo trocado.
   */
  async requestBody(request: ProxyRequest, headers: Headers): Promise<RequestInit['body']> {
    if (NO_BODY_METHODS.has(request.getMethod().toUpperCase())) return undefined
    const stream = request.getBodyStream()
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
   * `Location` no alvo -> URL do cliente + prefixo removido. Aceita URL
   * absoluta na origem do alvo ou path absoluto (`/x`, não `//x`); fora do
   * base path, outra origem ou inválido fica como está. Path absoluto
   * continua relativo (sem origem).
   */
  rewriteLocation(value: string, target: URL, client: ClientConnection, route: ProxyRoute): string {
    const relative = value.startsWith('/') && !value.startsWith('//')
    let location: URL
    try {
      location = new URL(value, relative ? target.origin : undefined)
    } catch {
      return value
    }
    const base = HttpProxy.basePath(target)
    if (location.origin !== target.origin || (!relative && client.host === undefined)) return value
    if (base !== '' && location.pathname !== base && !location.pathname.startsWith(`${base}/`)) return value
    const prefix = route.prefix === '/' ? '' : route.prefix ?? ''
    const path = `${prefix}${location.pathname.slice(base.length)}${location.search}${location.hash}`
    return relative ? path || '/' : `${client.protocol}://${client.host}${path}`
  }

  /** Encaminha `request` e escreve a resposta do upstream em `response`. */
  async forward(request: ProxyRequest, response: AsterResponse, route: ProxyRoute): Promise<AsterResponse> {
    try {
      return await this.run(request, response, route)
    } catch (error) {
      if (error instanceof ClientAbort) {
        // Ninguém lê esta resposta: sem corpo de erro nem log de erro. O 499
        // (convenção do nginx) só aparece em logs/métricas do lado do servidor.
        this.logger.debug('Proxy request aborted by the client', { Path: request.getPathname() })
        return response.status(499)
      }
      const proxyError = error instanceof ProxyError
        ? error
        : new ProxyError(502, ProxyErrorCodes.BAD_GATEWAY, 'Proxy failed', undefined, { cause: error })
      this.logger.error('Proxy request failed', proxyError.cause ?? proxyError, { Code: proxyError.code, Path: request.getPathname() })
      return proxyError.toResponse(response)
    }
  }

  private async run(request: ProxyRequest, response: AsterResponse, route: ProxyRoute): Promise<AsterResponse> {
    const clientSignal = request.signal
    if (clientSignal.aborted) throw new ClientAbort()
    const target = this.resolveTarget(request)
    const url = this.buildUrl(request, target, route)
    const client = new ClientConnection(request)
    const context: ProxyContext = { request, url, target, prefix: route.prefix }

    let headers = this.requestHeaders(request, target, client)
    headers = HttpProxy.sanitizeRequestHeaders(this.options.rewriteRequestHeaders?.(headers, context) ?? headers)
    const body = await this.requestBody(request, headers)
    const length = HttpProxy.requestLength(request, body)
    if (length !== undefined) headers.set('content-length', length)

    const controller = new AbortController()
    let timedOut = false
    const abortOnTimeout = () => {
      timedOut = true
      controller.abort(new ProxyError(504, ProxyErrorCodes.GATEWAY_TIMEOUT, 'Upstream timed out'))
    }
    const timeout = this.options.timeout ?? 30_000
    const headersTimer = timeout > 0 ? setTimeout(abortOnTimeout, timeout) : undefined
    const totalTimer = this.options.proxyTimeout ? setTimeout(abortOnTimeout, this.options.proxyTimeout) : undefined
    const onClientAbort = () => controller.abort(new ClientAbort())
    clientSignal.addEventListener('abort', onClientAbort, { once: true })
    const finish = () => {
      clearTimeout(headersTimer)
      clearTimeout(totalTimer)
      clientSignal.removeEventListener('abort', onClientAbort)
    }

    let upstream: globalThis.Response
    try {
      upstream = await fetch(url, {
        method: request.getMethod().toUpperCase(),
        headers,
        body,
        redirect: 'manual',
        signal: controller.signal,
        duplex: 'half'
      } as RequestInit)
    } catch (cause) {
      finish()
      if (clientSignal.aborted) throw new ClientAbort()
      if (timedOut) throw new ProxyError(504, ProxyErrorCodes.GATEWAY_TIMEOUT, 'Upstream timed out', undefined, { cause })
      const code = (cause as { cause?: { code?: unknown } }).cause?.code
      throw new ProxyError(502, ProxyErrorCodes.BAD_GATEWAY, 'Upstream request failed', typeof code === 'string' ? { reason: code } : undefined, { cause })
    }
    clearTimeout(headersTimer)
    this.logger.debug('Proxied request', { Method: request.getMethod(), Upstream: url.href, Status: upstream.status })

    try {
      this.writeResponse(upstream, response, { ...context, status: upstream.status }, client, route)
    } catch (error) {
      finish()
      void upstream.body?.cancel().catch(NOOP)
      throw error
    }
    return response.stream(HttpProxy.relay(upstream.body, finish), {
      contentType: upstream.headers.get('content-type') ?? undefined,
      length: upstream.body && !HttpProxy.isDecoded(upstream.headers) ? HttpProxy.contentLength(upstream.headers) : undefined
    })
  }

  private writeResponse(upstream: globalThis.Response, response: AsterResponse, context: ProxyContext, client: ClientConnection, route: ProxyRoute): void {
    let headers = HopByHop.strip(new Headers(upstream.headers))
    // `fetch` já descomprimiu: codificação e tamanho originais não valem mais.
    if (HttpProxy.isDecoded(upstream.headers)) headers.delete('content-encoding')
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
    // Cada linha como veio (RFC 6265 §4.1): nomes repetidos com `Path`
    // diferentes e linhas sem `=` são repassados sem alteração.
    for (const line of headers.getSetCookie()) response.appendCookie(line)
  }

  /**
   * Reaplica a limpeza após `rewriteRequestHeaders`: hop-by-hop e framing são
   * sempre do proxy. Cabeçalhos de encaminhamento definidos pelo hook ficam.
   */
  static sanitizeRequestHeaders(headers: Headers): Headers {
    HopByHop.strip(headers)
    // `host` já foi decidido pela política (`changeOrigin`) e pode ser trocado pelo hook.
    headers.delete('content-length')
    headers.delete('expect')
    return headers
  }

  /** Reaplica a limpeza após `rewriteResponseHeaders`: framing (RFC 9112 §6.1) é do core. */
  static sanitizeResponseHeaders(headers: Headers): Headers {
    HopByHop.strip(headers)
    headers.delete('content-length')
    headers.delete('transfer-encoding')
    return headers
  }

  /**
   * `Content-Length` do cliente, repassado só quando o corpo é o stream cru
   * (mesmo tamanho): sem ele o `fetch` reenquadra em chunked e upstreams que
   * exigem tamanho respondem 411 (RFC 9112 §6.3).
   */
  static requestLength(request: ProxyRequest, body: RequestInit['body']): string | undefined {
    if (!(body instanceof ReadableStream)) return undefined
    // Transfer-Encoding prevalece sobre Content-Length (RFC 9112 §6.1/§6.3): repassar
    // o tamanho com corpo chunked abriria brecha de request smuggling.
    if (request.getHeaders()['transfer-encoding'] !== undefined) return undefined
    const value: unknown = request.getHeaders()['content-length']
    return typeof value === 'string' && /^\d+$/.test(value) ? value : undefined
  }

  /** `Content-Length` só se for um inteiro único (`10, 10` ou lixo viram `undefined`). */
  static contentLength(headers: Headers): number | undefined {
    const value = headers.get('content-length')
    return value !== null && /^\d+$/.test(value) ? Number(value) : undefined
  }

  /** O `fetch` descomprime gzip/deflate/br/zstd sozinho; outras codificações passam intactas. */
  static isDecoded(headers: Headers): boolean {
    return /\b(gzip|x-gzip|deflate|br|zstd)\b/i.test(headers.get('content-encoding') ?? '')
  }

  /**
   * Repassa o corpo do upstream chamando `finish` no fim, no erro ou no
   * cancelamento (cliente saiu: o cancelamento chega ao `fetch`).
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
