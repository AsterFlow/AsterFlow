import type { AsterResponse } from '@asterflow/response'
import type { CorsHeaders, CorsLogger, CorsOptions, CorsOriginMatcher, CorsRequest, CorsRequestInfo, CorsRouteOptions } from '../types/cors'

/** `tchar` do RFC 9110 §5.6.2 (já em minúsculas para nomes de cabeçalho). */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
/**
 * Uma origem serializada (RFC 6454 §6.2): `scheme://host[:port]`. O host só aceita
 * ASCII visível sem `@` (credenciais), `?`, `#`, `/`, `,`, `\\`, espaço, controle ou obs-text.
 */
const ORIGIN_SYNTAX = /^[a-z][a-z0-9+.-]*:\/\/[A-Za-z0-9.\-_~%!$&'()*+;=:[\]]+$/i
/** Métodos que o Fetch normaliza para maiúsculas ("normalize a method"); os outros são comparados com a caixa exata. */
const NORMALIZED_METHODS: ReadonlySet<string> = new Set(['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT'])
/** Resultado da corrida de um matcher assíncrono que estourou o `matcherTimeoutMs`. */
const TIMEOUT = Symbol('cors.matcherTimeout')
/** Intervalo mínimo entre dois logs de falha do matcher na mesma política (evita inundar o log). */
const FAILURE_LOG_INTERVAL_MS = 60_000
/** Prefixo dos cabeçalhos do protocolo CORS; com política ativa, só os do plugin chegam ao cliente. */
const CORS_PREFIX = 'access-control-'

/** Forma normalizada de `origin`. */
type OriginRule =
  | { kind: 'any' }
  | { kind: 'reflect' }
  | { kind: 'list', exact: ReadonlySet<string>, patterns: readonly RegExp[] }
  | { kind: 'matcher', matcher: CorsOriginMatcher }

/**
 * Política CORS (Fetch Standard, "CORS protocol") de uma config: normaliza e
 * valida as opções uma vez, pré-calcula os valores fixos e calcula os
 * cabeçalhos de cada requisição. Instâncias são imutáveis e cacheadas por
 * `CorsPolicy.for(config, rota)`.
 */
export class CorsPolicy {
  static readonly DEFAULTS: CorsOptions = Object.freeze({
    origin: '*',
    credentials: false,
    methods: Object.freeze(['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE']),
    exposedHeaders: Object.freeze([]),
    preflightContinue: false,
    optionsSuccessStatus: 204,
    allowPrivateNetwork: false,
    matcherTimeoutMs: 5000
  })

  /** Requisição real recusada (ou sem `Origin`): só o `Vary`. */
  static readonly #DENIED_ACTUAL: CorsHeaders = Object.freeze({ Vary: 'Origin' })
  static readonly #cache = new WeakMap<object, WeakMap<object, CorsPolicy>>()
  static readonly #NO_ROUTE = {}
  /** Só objetos criados por `inspect()` contam como `CorsRequestInfo` (um objeto montado à mão é tratado como request). */
  static readonly #infos = new WeakSet<object>()

  readonly credentials: boolean
  readonly methods: readonly string[]
  readonly allowedHeaders: readonly string[] | undefined
  readonly exposedHeaders: readonly string[]
  readonly maxAge: number | undefined
  readonly preflightContinue: boolean
  readonly optionsSuccessStatus: 200 | 204
  readonly allowPrivateNetwork: boolean
  readonly matcherTimeoutMs: number
  /** Configurações válidas porém arriscadas; o plugin as loga uma vez. */
  readonly warnings: readonly string[]
  readonly #origin: OriginRule
  // Valores que só dependem da política: calculados uma vez, nunca por requisição.
  readonly #methodWildcard: boolean
  readonly #headerWildcard: boolean
  readonly #allowMethods: string | undefined
  readonly #allowHeaders: string | undefined
  readonly #exposeHeader: string | undefined
  readonly #preflightVary: string
  readonly #deniedPreflight: CorsHeaders
  /** ACAC/ACEH da requisição real (fixos por política). */
  readonly #actualExtras: CorsHeaders
  /** Requisição real permitida com origem `'*'`: sempre o mesmo conjunto. */
  readonly #anyActual: CorsHeaders
  /** Último log de falha do matcher (ms) e quantas falhas foram suprimidas desde então. */
  #lastFailureLog = Number.NEGATIVE_INFINITY
  #suppressedFailures = 0

  constructor(options: CorsOptions) {
    const warnings: string[] = []
    this.credentials = CorsPolicy.#boolean('credentials', options.credentials)
    this.preflightContinue = CorsPolicy.#boolean('preflightContinue', options.preflightContinue)
    this.allowPrivateNetwork = CorsPolicy.#boolean('allowPrivateNetwork', options.allowPrivateNetwork)
    this.optionsSuccessStatus = CorsPolicy.#successStatus(options.optionsSuccessStatus)
    this.matcherTimeoutMs = CorsPolicy.#timeout(options.matcherTimeoutMs)
    this.#origin = CorsPolicy.#parseOrigin(options.origin, warnings)
    this.methods = CorsPolicy.#methods(options.methods)
    this.allowedHeaders = options.allowedHeaders === undefined ? undefined : CorsPolicy.#headerNames('allowedHeaders', options.allowedHeaders)
    let exposedHeaders = CorsPolicy.#exposed(options.exposedHeaders)
    this.maxAge = CorsPolicy.#maxAge(options.maxAge)

    if (this.credentials) {
      // `*` + credenciais falha fechado no navegador; refletir tudo aqui o tornaria uma brecha (origin reflection).
      if (this.#origin.kind === 'any') {
        throw new TypeError('cors: "credentials: true" cannot be used with origin "*"; list the allowed origins, or pass origin: true to explicitly reflect every origin')
      }
      if (this.#origin.kind === 'reflect') warnings.push('credentials with origin true reflects every Origin with credentials; list the allowed origins instead')
      if (this.methods.includes('*')) warnings.push('methods "*" is not a wildcard with credentials; the requested method is reflected')
      if (this.allowedHeaders?.includes('*')) warnings.push('allowedHeaders "*" is not a wildcard with credentials; the requested headers are reflected')
      if (exposedHeaders.includes('*')) {
        warnings.push('exposedHeaders "*" is not a wildcard with credentials and was dropped')
        exposedHeaders = exposedHeaders.filter((name) => name !== '*')
      }
    }
    this.exposedHeaders = exposedHeaders
    this.warnings = Object.freeze(warnings)

    this.#methodWildcard = this.methods.includes('*')
    this.#headerWildcard = this.allowedHeaders?.includes('*') === true
    this.#allowMethods = this.methods.length > 0 ? this.methods.join(', ') : undefined
    this.#allowHeaders = this.allowedHeaders && this.allowedHeaders.length > 0 ? this.allowedHeaders.join(', ') : undefined
    this.#exposeHeader = exposedHeaders.length > 0 ? exposedHeaders.join(', ') : undefined
    const vary = ['Origin', 'Access-Control-Request-Method', 'Access-Control-Request-Headers']
    if (this.allowPrivateNetwork) vary.push('Access-Control-Request-Private-Network')
    this.#preflightVary = vary.join(', ')
    this.#deniedPreflight = Object.freeze({ Vary: this.#preflightVary })
    this.#actualExtras = Object.freeze({
      ...this.credentials && { 'Access-Control-Allow-Credentials': 'true' },
      ...this.#exposeHeader !== undefined && { 'Access-Control-Expose-Headers': this.#exposeHeader }
    })
    this.#anyActual = Object.freeze({ 'Access-Control-Allow-Origin': '*', ...this.#actualExtras, Vary: 'Origin' })
  }

  /**
   * Política efetiva de `options` com o override da rota (`.cors(...)`), em cache.
   * `null` quando a rota desligou o CORS (`.cors(false)`). Chaves `undefined`
   * do override são ignoradas (não apagam o valor global).
   */
  static for(options: CorsOptions): CorsPolicy
  static for(options: CorsOptions, route: CorsRouteOptions | undefined): CorsPolicy | null
  static for(options: CorsOptions, route?: CorsRouteOptions): CorsPolicy | null {
    if (route === false) return null
    const key = route ?? CorsPolicy.#NO_ROUTE
    let byRoute = CorsPolicy.#cache.get(options)
    if (!byRoute) CorsPolicy.#cache.set(options, byRoute = new WeakMap())
    let policy = byRoute.get(key)
    if (!policy) byRoute.set(key, policy = new CorsPolicy(route ? CorsPolicy.#merge(options, route) : options))
    return policy
  }

  /** Lê os cabeçalhos da requisição uma única vez; o resultado é repassado a `headers()` e afins. */
  static inspect(request: CorsRequest): CorsRequestInfo {
    const headers: Readonly<Record<string, string | undefined>> = request.getHeaders()
    const method = request.getMethod()
    const requested = headers['access-control-request-method']
    const preflight = method.toUpperCase() === 'OPTIONS' && headers.origin !== undefined && requested !== undefined
    const info: CorsRequestInfo = Object.freeze({ request, headers, preflight, routeMethod: preflight ? requested : method })
    CorsPolicy.#infos.add(info)
    return info
  }

  /** `target` já inspecionado (reaproveita o `inspect()`) ou a própria requisição. */
  static #infoOf(target: CorsRequest | CorsRequestInfo): CorsRequestInfo {
    return CorsPolicy.#isInfo(target) ? target : CorsPolicy.inspect(target)
  }

  /** Só confia em objetos criados pelo próprio `inspect()`. */
  static #isInfo(target: CorsRequest | CorsRequestInfo): target is CorsRequestInfo {
    return CorsPolicy.#infos.has(target)
  }

  /**
   * Grava `headers` na resposta. Todo `Access-Control-*` já presente (de qualquer
   * caixa, posto pelo handler) é removido: o conjunto calculado pela política é
   * autoritativo, então uma origem recusada nunca sai com um ACAO/ACAC do handler.
   * `Vary` é fundido (sem diferenciar caixa, sem duplicatas, `*` absorve tudo) e
   * cada cabeçalho fica numa única chave: o `Headers` do `serialize()` não
   * diferencia caixa e ficaria só com a última. Valores de `Vary` que não são
   * string (JS sem tipos, `any`) são convertidos como o `Headers.set` faria;
   * `null`/`undefined` são ignorados.
   */
  static applyTo(response: AsterResponse, headers: CorsHeaders): void {
    const header: Record<string, string> = {}
    const vary: string[] = []
    for (const [name, value] of Object.entries(response.context.header) as [string, unknown][]) {
      const lower = name.toLowerCase()
      if (lower === 'vary') {
        if (value != null) vary.push(String(value))
      } else if (!lower.startsWith(CORS_PREFIX)) header[name] = value as string
    }
    for (const [name, value] of Object.entries(headers)) {
      if (name.toLowerCase() === 'vary') vary.push(String(value))
      else header[name] = value
    }
    const merged = CorsPolicy.#mergeVary(vary)
    if (merged) header.Vary = merged
    response.context = { ...response.context, header }
  }

  /**
   * Valor do `Access-Control-Allow-Origin`: `'*'` ou a própria `Origin` da
   * requisição; `null` quando ausente, malformada (lista, vazia, com caminho) ou
   * recusada. Um matcher que lança ou estoura `matcherTimeoutMs` recusa.
   */
  allowOrigin(request: CorsRequest, logger?: CorsLogger): Promise<string | null> {
    return this.#allowOrigin(request.getHeaders().origin, request, logger)
  }

  /** `origin` vem sempre do próprio `request` (via `inspect`), nunca de fora. */
  async #allowOrigin(origin: string | undefined, request: CorsRequest, logger: CorsLogger | undefined): Promise<string | null> {
    if (origin === undefined || (origin !== 'null' && !ORIGIN_SYNTAX.test(origin))) return null
    const rule = this.#origin
    switch (rule.kind) {
    case 'any': return '*'
    case 'reflect': return origin
    case 'list': return rule.exact.has(origin) || rule.patterns.some((pattern) => pattern.test(origin)) ? origin : null
    case 'matcher': return this.#match(rule.matcher, origin, request, logger)
    }
  }

  /**
   * Cabeçalhos da requisição: os de preflight ou os da requisição real. `target` é
   * a requisição ou o resultado de `CorsPolicy.inspect(request)` (evita reinspecionar);
   * a `Origin` e o `request` do matcher vêm sempre do mesmo objeto.
   */
  async headers(target: CorsRequest | CorsRequestInfo, logger?: CorsLogger): Promise<CorsHeaders> {
    const info = CorsPolicy.#infoOf(target)
    return info.preflight ? this.preflightHeaders(info, logger) : this.actualHeaders(info, logger)
  }

  /** Requisição real: ACAO, ACAC, ACEH e `Vary: Origin` (sempre, para caches compartilhados). */
  async actualHeaders(target: CorsRequest | CorsRequestInfo, logger?: CorsLogger): Promise<CorsHeaders> {
    const info = CorsPolicy.#infoOf(target)
    const allowed = await this.#allowOrigin(info.headers.origin, info.request, logger)
    if (allowed === null) return CorsPolicy.#DENIED_ACTUAL
    if (allowed === '*') return this.#anyActual
    return { 'Access-Control-Allow-Origin': allowed, ...this.#actualExtras, Vary: 'Origin' }
  }

  /** Preflight: ACAO, ACAC, ACAM, ACAH, ACMA, Private Network e o `Vary` dos campos refletidos. */
  async preflightHeaders(target: CorsRequest | CorsRequestInfo, logger?: CorsLogger): Promise<CorsHeaders> {
    const info = CorsPolicy.#infoOf(target)
    const allowed = await this.#allowOrigin(info.headers.origin, info.request, logger)
    if (allowed === null) return this.#deniedPreflight

    const methods = this.#methodsFor(info.headers['access-control-request-method'])
    const allowHeaders = this.#headersFor(CorsPolicy.#headerList(info.headers['access-control-request-headers']))
    const privateNetwork = this.allowPrivateNetwork && info.headers['access-control-request-private-network'] === 'true'
    return {
      'Access-Control-Allow-Origin': allowed,
      ...this.credentials && { 'Access-Control-Allow-Credentials': 'true' },
      ...methods && { 'Access-Control-Allow-Methods': methods },
      ...allowHeaders && { 'Access-Control-Allow-Headers': allowHeaders },
      ...this.maxAge !== undefined && { 'Access-Control-Max-Age': String(this.maxAge) },
      ...privateNetwork && { 'Access-Control-Allow-Private-Network': 'true' },
      Vary: this.#preflightVary
    }
  }

  /**
   * Matcher síncrono é chamado direto; qualquer thenable (Promise nativa, de outro
   * realm ou customizada) é normalizado com `Promise.resolve` e corre contra `matcherTimeoutMs`.
   */
  async #match(matcher: CorsOriginMatcher, origin: string, request: CorsRequest, logger: CorsLogger | undefined): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const result: unknown = matcher(origin, request)
      const verdict = typeof (result as PromiseLike<boolean> | null | undefined)?.then === 'function'
        ? await Promise.race([
          Promise.resolve(result as PromiseLike<boolean>),
          new Promise<typeof TIMEOUT>((resolve) => { timer = setTimeout(resolve, this.matcherTimeoutMs, TIMEOUT) })
        ])
        : result
      if (verdict === TIMEOUT) {
        this.#logFailure(logger, 'CORS origin matcher timed out; origin denied', undefined, { Origin: origin, TimeoutMs: this.matcherTimeoutMs })
        return null
      }
      return verdict === true ? origin : null
    } catch (error) {
      this.#logFailure(logger, 'CORS origin matcher failed; origin denied', error, { Origin: origin })
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Loga a falha do matcher no máximo uma vez a cada `FAILURE_LOG_INTERVAL_MS` por
   * política; o log seguinte informa quantas foram suprimidas (`Suppressed`).
   */
  #logFailure(logger: CorsLogger | undefined, message: string, error: unknown, details: Record<string, unknown>): void {
    if (!logger) return
    const now = Date.now()
    if (now - this.#lastFailureLog < FAILURE_LOG_INTERVAL_MS) {
      this.#suppressedFailures++
      return
    }
    const suppressed = this.#suppressedFailures
    this.#lastFailureLog = now
    this.#suppressedFailures = 0
    logger.error(message, error, suppressed > 0 ? { ...details, Suppressed: suppressed } : details)
  }

  /** `*` só é curinga sem credenciais; com elas o método pedido é refletido. */
  #methodsFor(requested: string | undefined): string | undefined {
    if (!this.#methodWildcard) return this.#allowMethods
    if (!this.credentials) return '*'
    const method = requested?.trim()
    return method && TOKEN.test(method) ? method : undefined
  }

  /** `undefined` (padrão) reflete os pedidos; `*` não cobre `Authorization` e não é curinga com credenciais. */
  #headersFor(requested: readonly string[]): string | undefined {
    if (this.allowedHeaders === undefined || (this.#headerWildcard && this.credentials)) {
      return requested.length > 0 ? requested.join(', ') : undefined
    }
    if (this.#headerWildcard) return requested.includes('authorization') ? '*, Authorization' : '*'
    return this.#allowHeaders
  }

  /** Override da rota sobre a config global, ignorando chaves `undefined`. */
  static #merge(options: CorsOptions, route: Partial<CorsOptions>): CorsOptions {
    const merged: CorsOptions = { ...options }
    for (const key of Object.keys(route) as (keyof CorsOptions)[]) {
      if (route[key] !== undefined) Object.assign(merged, { [key]: route[key] })
    }
    return merged
  }

  static #parseOrigin(origin: CorsOptions['origin'], warnings: string[]): OriginRule {
    if (origin === true) return { kind: 'reflect' }
    if (origin === '*') return { kind: 'any' }
    if (typeof origin === 'function') return { kind: 'matcher', matcher: origin }

    const entries: readonly unknown[] = Array.isArray(origin) ? origin : [origin]
    if (entries.length === 0) throw new TypeError('cors: "origin" must not be an empty list')
    const exact = new Set<string>()
    const patterns: RegExp[] = []
    for (const entry of entries) {
      if (entry instanceof RegExp) {
        warnings.push(...CorsPolicy.#patternRisks(entry))
        // Sem `g`/`y`: `lastIndex` faria testes repetidos alternarem.
        patterns.push(new RegExp(entry.source, entry.flags.replace(/[gy]/g, '')))
      } else if (typeof entry === 'string') {
        exact.add(CorsPolicy.#serializeOrigin(entry, warnings))
      } else {
        throw new TypeError(`cors: invalid origin entry ${String(entry)}; expected a string, RegExp, true or a function`)
      }
    }
    return { kind: 'list', exact, patterns }
  }

  /**
   * Erros clássicos de RegExp de origem (OWASP WSTG-CLNT-07): falta de `^`/`$`,
   * `|` fora de grupo (`^a|b$` ancora cada lado só pela metade) e `.` sem escape.
   */
  static #patternRisks(pattern: RegExp): string[] {
    const source = pattern.source
    const risks: string[] = []
    if (!source.startsWith('^') || !source.endsWith('$')) {
      risks.push(`origin ${String(pattern)} is not anchored with ^ and $ and may match unintended origins`)
    }
    let depth = 0
    let inClass = false
    let alternation = false
    let dot = false
    for (let index = 0; index < source.length; index++) {
      const char = source[index]
      if (char === '\\') index++
      else if (inClass) inClass = char !== ']'
      else if (char === '[') inClass = true
      else if (char === '(') depth++
      else if (char === ')') depth--
      else if (char === '|' && depth === 0) alternation = true
      else if (char === '.') dot = true
    }
    if (alternation) risks.push(`origin ${String(pattern)} has a top-level "|", so ^ and $ do not bind every alternative; write it as ^(?:a|b)$`)
    if (dot) risks.push(`origin ${String(pattern)} has an unescaped "." that matches any character; escape it as \\.`)
    return risks
  }

  /** `'https://App.Example.com/'` vira `'https://app.example.com'`; caminho, query, fragmento ou credenciais são erro. */
  static #serializeOrigin(value: string, warnings: string[]): string {
    if (value === 'null') {
      warnings.push('origin "null" is allowed; it can be sent by sandboxed iframes and file: pages controlled by anyone')
      return value
    }
    let url: URL
    try {
      url = new URL(value)
    } catch {
      throw new TypeError(`cors: invalid origin "${value}"; expected a serialized origin such as "https://example.com"`)
    }
    if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash || value.includes('#') || url.username || url.password) {
      throw new TypeError(`cors: invalid origin "${value}"; an origin has no path, query, fragment or credentials`)
    }
    return `${url.protocol}//${url.host}`
  }

  static #boolean(option: string, value: boolean): boolean {
    if (typeof value !== 'boolean') throw new TypeError(`cors: "${option}" must be a boolean, got ${String(value)}`)
    return value
  }

  static #successStatus(value: 200 | 204): 200 | 204 {
    if (value !== 200 && value !== 204) throw new TypeError(`cors: "optionsSuccessStatus" must be 200 or 204, got ${String(value)}`)
    return value
  }

  static #timeout(value = 5000): number {
    if (!Number.isInteger(value) || value <= 0) throw new TypeError(`cors: "matcherTimeoutMs" must be a positive integer, got ${String(value)}`)
    return value
  }

  /** Tokens válidos (RFC 9110), sem espaços nas pontas; a lista precisa ser um array. */
  static #tokens(option: string, values: readonly string[]): string[] {
    if (!Array.isArray(values)) throw new TypeError(`cors: "${option}" must be an array of strings`)
    return values.map((value) => {
      const token = typeof value === 'string' ? value.trim() : ''
      if (!TOKEN.test(token)) throw new TypeError(`cors: invalid ${option} entry ${JSON.stringify(value)}`)
      return token
    })
  }

  /** Só os seis métodos normalizados pelo Fetch viram maiúsculos; o resto mantém a caixa (comparação exata). */
  static #methods(values: readonly string[]): string[] {
    const methods = CorsPolicy.#tokens('methods', values).map((method) => {
      const upper = method.toUpperCase()
      return NORMALIZED_METHODS.has(upper) ? upper : method
    })
    return [...new Set(methods)]
  }

  /** Nomes de cabeçalho sem diferenciar caixa; mantém a primeira grafia. */
  static #exposed(values: readonly string[]): string[] {
    const out: string[] = []
    for (const token of CorsPolicy.#tokens('exposedHeaders', values)) {
      if (!out.some((seen) => seen.toLowerCase() === token.toLowerCase())) out.push(token)
    }
    return out
  }

  static #headerNames(option: string, values: readonly string[]): string[] {
    return [...new Set(CorsPolicy.#tokens(option, values).map((name) => name.toLowerCase()))]
  }

  /** `Access-Control-Request-Headers` saneado: tokens válidos, minúsculos, sem duplicatas. */
  static #headerList(value: string | undefined): string[] {
    if (!value) return []
    const names = value.split(',').map((name) => name.trim().toLowerCase()).filter((name) => TOKEN.test(name))
    return [...new Set(names)]
  }

  static #maxAge(value: number | undefined): number | undefined {
    if (value === undefined) return undefined
    if (!Number.isInteger(value) || value < 0) throw new TypeError(`cors: "maxAge" must be a non-negative integer, got ${String(value)}`)
    return value
  }

  static #mergeVary(values: readonly string[]): string {
    const out: string[] = []
    for (const name of values.flatMap((value) => value.split(',')).map((name) => name.trim())) {
      if (name === '*') return '*'
      if (name && !out.some((seen) => seen.toLowerCase() === name.toLowerCase())) out.push(name)
    }
    return out.join(', ')
  }
}
