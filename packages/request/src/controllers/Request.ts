import type { Runtime } from '@asterflow/adapter'
import { Analyze } from '@asterflow/url-parser'
import type { BaseBodyOptions, BodyState, GetBodyOptions, RequestAbstract, RequestLocals, RequestType } from '../types/request'
import { BodyConsumedError, BodyLimit, BodyTooLargeError } from '../utils/BodyLimit'
import { HeaderMap } from '../utils/headers'
import { DisconnectSignal } from '../utils/DisconnectSignal'
import { ForwardedHeader } from '../utils/Forwarded'

export class AsterRequest<
  const Drive extends Runtime = Runtime.Node,
  const Extension extends Record<string, unknown> = {}
> implements RequestAbstract {
  raw: RequestType[Drive]
  url: Analyze<string, any>
  #base!: RequestAbstract
  /** A implementação do runtime. Trocar a base descarta os caches de cabeçalhos. */
  private get base(): RequestAbstract { return this.#base }
  private set base(value: RequestAbstract) {
    this.#base = value
    this.#headers = undefined
    this.#rawHeaders = undefined
  }
  /** Armazenamento por pedido, compartilhado entre hooks, middlewares e handler (ver `RequestLocals`). */
  readonly locals: RequestLocals = {}
  /**
   * Limite do corpo em bytes (`AsterFlowOptions.maxBodyBytes`, definido pelo
   * adapter). `getBodyStream()` e o `getBody()` dos adapters Node/Bun lançam
   * `BodyTooLargeError` acima dele. `undefined`: sem limite.
   */
  maxBodyBytes: number | undefined = undefined
  /**
   * Drenagem após 413 por app (`AsterFlowOptions.body`, definida pelo
   * adapter), em `getBody()` e `getBodyStream()` nos 4 adapters. Mesma ordem
   * de `trustProxy`: este valor (app) > static da classe registrada >
   * padrão de processo (`BodyLimit.drainCap`/`drainTimeoutMs` no stream do
   * Bun; `IncomingBody.drainLimit`/`drainGraceMs` no Node/Express/Fastify).
   * Ver `getDrainOptions()`.
   */
  drainCap: number | undefined = undefined
  drainTimeoutMs: number | undefined = undefined
  /**
   * Teto de bufferização de `getBody({ maxBytes })` sem `maxBodyBytes`
   * (`AsterFlowOptions.body.maxBufferBytes`, definido pelo adapter). Com ele,
   * a leitura memoizada usa este teto e `maxBytes` é conferido depois: a
   * rejeição por chamada não envenena um `getBody()` seguinte.
   */
  maxBufferBytes: number | undefined = undefined
  /**
   * Padrão de `getOrigin({ trustProxy })` (`AsterFlowOptions.trustProxy`,
   * definido pelo adapter). Precedência: opção da chamada > este valor >
   * static `trustProxy` da classe > `false`.
   */
  trustProxy: boolean | undefined = undefined
  /** `'unread'` até a primeira leitura; `'streamed'` depois de um `getBodyStream()` não nulo. */
  bodyState: BodyState = 'unread'
  private bodyRead = false
  /** `true` quando a leitura memoizada falhou só pelo `maxBytes` de uma chamada (`readBounded`). */
  private bodyConsumedByPerCall = false
  private bodyValue: unknown = undefined
  private searchParams: URLSearchParams | undefined = undefined
  private abortSignal: AbortSignal | undefined = undefined

  constructor(request: RequestType[Drive], base: RequestAbstract) {
    this.raw = request
    this.url = new Analyze(base.getPathname())
    this.base = base
  }

  /**
   * Corpo parseado, memoizado: chamadas seguintes devolvem o mesmo valor (a
   * mesma `Promise`, quando a base é assíncrona) sem reler. Um erro síncrono
   * da base não é memoizado.
   *
   * `options.maxBytes`: limite só desta chamada (nunca acima de
   * `maxBodyBytes`). Um `Content-Length` declarado acima dele rejeita com
   * `BodyTooLargeError(maxBytes)` sem ler nada. Sem `Content-Length`
   * (chunked) e sem `maxBodyBytes`: com `maxBufferBytes` a leitura memoizada
   * usa esse teto e `maxBytes` é pós-checagem (não memoiza); sem ele, usa
   * `maxBytes` como limite e um `getBody()` seguinte rejeita com
   * `BodyConsumedError` (ver `readBounded`). Com
   * `maxBodyBytes`, o corpo é lido **com o limite global** (a leitura memoizada,
   * compartilhada com os outros chamadores) e o tamanho lido
   * (`RequestAbstract.getBodySize()`) é comparado com `maxBytes` depois: só
   * esta chamada rejeita; um `getBody()` seguinte (ou concorrente) resolve
   * normalmente. Custo: o corpo é bufferizado até `maxBodyBytes` antes de a
   * chamada com limite menor falhar. Bases sem `getBodySize()` (e corpos já
   * parseados por Express/Fastify como objeto) só têm o `Content-Length`
   * conferido. Rejeições por `maxBytes` têm `BodyTooLargeError.perCall === true`.
   */
  getBody(options?: GetBodyOptions & BaseBodyOptions): Promise<unknown> | unknown {
    // `limit` (forma de `RequestAbstract`, quando este request serve de base) vale como `maxBytes`.
    const maxBytes = options?.maxBytes ?? options?.limit
    if (maxBytes === undefined || (this.maxBodyBytes !== undefined && maxBytes >= this.maxBodyBytes)) return this.readPlain()
    try {
      BodyLimit.checkDeclared(this.getHeaders()['content-length'], maxBytes)
    } catch {
      return Promise.reject(new BodyTooLargeError(maxBytes, { perCall: true }))
    }
    const check = (body: unknown): unknown => {
      const size = this.base.getBodySize?.()
      if (size !== undefined && size > maxBytes) throw new BodyTooLargeError(maxBytes, { perCall: true })
      return body
    }
    // Sem limite global e corpo ainda não lido: a leitura usa `maxBytes`
    // como limite (a memória fica limitada também em corpo chunked).
    // Com `maxBufferBytes` (e sem `maxBodyBytes`), a leitura memoizada usa o
    // teto do app e `maxBytes` vira pós-checagem: nada por chamada é memoizado.
    const bounded = this.maxBodyBytes === undefined && !this.bodyRead
    const value = !bounded ? this.readBody()
      : this.maxBufferBytes !== undefined ? this.readBody({ limit: Math.max(maxBytes, this.maxBufferBytes) }, false)
        : this.readBounded(maxBytes)
    return value instanceof Promise ? value.then(check) : check(value)
  }

  /**
   * Leitura com `maxBytes` como limite quando não há `maxBodyBytes`. O limite
   * vai explícito para a base (`RequestAbstract.getBody({ limit })`): nada no
   * request é alterado, então um `getBodyStream()` concorrente não o herda.
   * Uma base que ignora `limit` lê sem limite e `getBody()` ainda confere o
   * tamanho lido. Uma falha aqui fica memoizada, com `perCall: true`: os bytes
   * já foram consumidos e não há como reler o corpo, então um `getBody()`
   * seguinte (mesmo sem `maxBytes`) rejeita com `BodyConsumedError`. Para
   * evitar isso, defina `maxBodyBytes` ou `body.maxBufferBytes` no app.
   */
  private readBounded(maxBytes: number): Promise<unknown> | unknown {
    this.bodyConsumedByPerCall = true
    return this.readBody({ limit: maxBytes })
  }

  /**
   * `getBody()` sem limite por chamada. Depois de uma leitura com `maxBytes`
   * que falhou (sem `maxBodyBytes`/`maxBufferBytes`), rejeita com um erro
   * distinto (`BodyConsumedError`, subclasse de `BodyTooLargeError` com
   * `consumed: true`) em vez de repetir o 413 por chamada: o corpo foi
   * consumido e não pode ser relido.
   */
  private readPlain(): Promise<unknown> | unknown {
    const value = this.readBody()
    if (!this.bodyConsumedByPerCall || !(value instanceof Promise)) return value
    return value.catch((err: unknown) => {
      throw BodyTooLargeError.is(err) && err.perCall ? new BodyConsumedError(err.limit) : err
    })
  }

  /** Leitura memoizada usada por `getBody()`. `perCall`: marca um 413 da base como por chamada. */
  private readBody(options?: BaseBodyOptions, perCall = true): Promise<unknown> | unknown {
    if (this.bodyRead) return this.bodyValue
    if (this.bodyState === 'unread') this.bodyState = 'reading'
    let value: unknown
    try {
      value = options ? this.base.getBody(options) : this.base.getBody()
    } catch (err) {
      this.bodyState = 'unread'
      throw err
    }
    if (perCall && options?.limit !== undefined && value instanceof Promise) value = value.catch((err: unknown) => {
      throw BodyTooLargeError.is(err) ? new BodyTooLargeError(err.limit, { perCall: true }) : err
    })
    this.bodyRead = true
    this.bodyValue = value
    const settle = () => {
      if (this.bodyState === 'reading') this.bodyState = 'read'
    }
    if (value instanceof Promise) value.then(settle, settle)
    else settle()
    return value
  }
  /**
   * Cache de `getHeaders()`, ligado por padrão: a primeira leitura fica
   * guardada no request (headers de um pedido não mudam) e é zerada quando
   * `base` é trocada. `false` volta a ler a base a cada chamada.
   * `getRawHeaders()`/`getHeaderAll()` sempre usam cache próprio.
   */
  static cacheHeaders = true
  /**
   * Padrão de drenagem para a classe (subclasse/mixin registrada no app via
   * `this.classes`). Perde para o valor do app (`drainCap` da instância).
   * `undefined` (padrão) usa o padrão de processo.
   */
  static drainCap: number | undefined = undefined
  static drainTimeoutMs: number | undefined = undefined
  /** Padrão de `trustProxy` em `getOrigin()` para a classe (subclasse/mixin). `undefined`: `false`. */
  static trustProxy: boolean | undefined = undefined
  #headers: Record<string, string> | undefined = undefined
  #rawHeaders: Array<[string, string]> | undefined = undefined

  /**
   * Headers com nomes minúsculos; valores repetidos unidos por `', '`. Para
   * valores repetidos separados, use `getHeaderAll()`/`getRawHeaders()`.
   * Ver `AsterRequest.cacheHeaders`. Com o cache, o objeto devolvido é o
   * mesmo em toda chamada: trate-o como somente leitura (copie antes de mudar).
   */
  getHeaders(): Record<string, string> {
    if (!(this.constructor as typeof AsterRequest).cacheHeaders) return this.base.getHeaders()
    this.#headers ??= this.base.getHeaders()
    return this.#headers
  }
  /**
   * Linhas de header como recebidas (`[nome minúsculo, valor]`), sem juntar
   * duplicados, quando o adapter tem acesso a elas (Node, Express, Fastify).
   * Bun/Fetch: a Fetch API já juntou os duplicados, então vira um par por
   * nome a partir de `getHeaders()`. Em cache depois da primeira chamada.
   */
  getRawHeaders(): Array<[string, string]> {
    this.#rawHeaders ??= this.base.getRawHeaders?.() ?? Object.entries(this.getHeaders())
    return this.#rawHeaders
  }
  /**
   * Todos os valores de `name`, um por linha recebida (Node, Express,
   * Fastify). Bun/Fetch juntam linhas repetidas (a Fetch padrão com `', '`,
   * o que quebra `Cookie`: a RFC 6265bis §4.2.1 manda `'; '`): para
   * `cookie`, o valor juntado é re-separado pela heurística de
   * `HeaderMap.splitMergedCookie`; outros nomes voltam como um valor só.
   * Usa o cache de `getRawHeaders()`.
   */
  getHeaderAll(name: string): string[] {
    const lower = name.toLowerCase()
    const values = this.getRawHeaders().filter(([key]) => key === lower).map(([, value]) => value)
    if (this.base.getRawHeaders || lower !== 'cookie') return values
    return values.flatMap((value) => HeaderMap.splitMergedCookie(value))
  }
  /**
   * Origem efetiva do pedido (`https://example.com:8443`), ou `undefined` sem
   * `Host` válido. O protocolo padrão é `options.protocol`, senão o do socket
   * (`RequestAbstract.getProtocol()`: TLS no Node/Express/Fastify, URL no
   * Bun), senão `'http'`. Com `trustProxy: true` usa **ou** `Forwarded` (RFC
   * 7239, primeiro elemento, quoted-strings respeitadas) quando ele traz
   * `proto`/`host`, **ou** o par `X-Forwarded-Proto`/`X-Forwarded-Host`
   * (primeiro valor), nunca uma mistura dos dois. O host passa por uma lista
   * de permissão (`ForwardedHeader.isHost`). Só ligue `trustProxy` atrás de
   * um proxy que reescreve esses cabeçalhos.
   */
  getOrigin(options: { trustProxy?: boolean, protocol?: 'http' | 'https' } = {}): string | undefined {
    const headers = this.getHeaders()
    let protocol: string = options.protocol ?? this.base.getProtocol?.() ?? 'http'
    let host = headers.host
    if (options.trustProxy ?? this.trustProxy ?? (this.constructor as typeof AsterRequest).trustProxy) {
      const pairs = ForwardedHeader.first(headers.forwarded ?? '')
      const fromForwarded = pairs.has('proto') || pairs.has('host')
      const proto = fromForwarded ? pairs.get('proto') : ForwardedHeader.firstValue(headers['x-forwarded-proto'])
      const forwardedHost = fromForwarded ? pairs.get('host') : ForwardedHeader.firstValue(headers['x-forwarded-host'])
      protocol = proto || protocol
      host = forwardedHost || host
    }
    protocol = protocol.toLowerCase()
    if (!host || (protocol !== 'http' && protocol !== 'https') || !ForwardedHeader.isHost(host)) return undefined
    return `${protocol}://${host.toLowerCase()}`
  }
  /**
   * Opções de drenagem após 413 efetivas neste pedido: app (`drainCap`/
   * `drainTimeoutMs` da instância) > static da classe. `undefined` em um
   * campo: quem drena usa o próprio padrão de processo.
   */
  getDrainOptions(): { cap?: number, timeoutMs?: number } {
    const Ctor = this.constructor as typeof AsterRequest
    return { cap: this.drainCap ?? Ctor.drainCap, timeoutMs: this.drainTimeoutMs ?? Ctor.drainTimeoutMs }
  }
  getMethod() { return this.base.getMethod() }
  /** Alvo do pedido: path **com** a query string (`/users?page=2`). Ver `getPath()`/`getSearch()`. */
  getPathname() { return this.base.getPathname() }
  /** Só o path, sem `?query` nem `#fragmento` (`/users`). */
  getPath(): string {
    const target = this.base.getPathname()
    const end = target.search(/[?#]/)
    return end === -1 ? target : target.slice(0, end)
  }
  /** A query string com o `?` (`'?page=2'`), ou `''` quando não há. */
  getSearch(): string {
    const full = this.base.getPathname()
    const hash = full.indexOf('#')
    const target = hash === -1 ? full : full.slice(0, hash)
    const start = target.indexOf('?')
    return start === -1 || start === target.length - 1 ? '' : target.slice(start)
  }
  /** Primeiro valor de `name` na query (decodificado), ou `undefined`. */
  getQuery(name: string): string | undefined {
    return this.query().get(name) ?? undefined
  }
  /** Todos os valores de `name` na query, na ordem (`?a=1&a=2` → `['1', '2']`). */
  getQueryAll(name: string): string[] {
    return this.query().getAll(name)
  }
  /**
   * Abortado quando o cliente desconecta antes do fim da resposta (todos os
   * adapters). Criado na primeira leitura; nunca `undefined` (sem suporte da
   * base, é um sinal que nunca aborta).
   */
  get signal(): AbortSignal {
    this.abortSignal ??= this.base.getSignal?.() ?? DisconnectSignal.never()
    return this.abortSignal
  }
  /** Corpo cru em streaming (`null` se já consumido ou se o adapter não suporta). */
  getBodyStream(): ReadableStream<Uint8Array> | null {
    const stream = this.base.getBodyStream?.() ?? null
    if (!stream) return null
    this.bodyState = 'streamed'
    if (this.maxBodyBytes === undefined) return stream
    return BodyLimit.stream(stream, this.maxBodyBytes, this.base.getHeaders()['content-length'], this.getDrainOptions())
  }
  /** Endereço do socket do cliente (sem `X-Forwarded-For`). */
  getIp(): string | undefined { return this.base.getIp?.() }

  /** `URLSearchParams` da query, em cache. */
  private query(): URLSearchParams {
    this.searchParams ??= new URLSearchParams(this.getSearch())
    return this.searchParams
  }

  extend<E extends Record<string, unknown>>(extension: E) {
    Object.assign(this, extension)
    return this as unknown as Request<Drive, Extension & E>
  }
}

/**
 * `AsterRequest` de qualquer runtime: o tipo de `HookArgs.request`. Plugins
 * devem tipar parâmetros com ele (e não com `AsterRequest`, que é Node por
 * padrão) para receber o request dos hooks sem cast.
 */
export type AnyAsterRequest = AsterRequest<Runtime>

export type Request<
  Drive extends Runtime = Runtime.Node,
  Extension extends Record<string, unknown> = {}
> = AsterRequest<Drive, Extension> & Extension

export const Request: {
  new <Drive extends Runtime = Runtime.Node>(
    request: RequestType[Drive],
    base: RequestAbstract
  ): Request<Drive, {}>
} = AsterRequest
