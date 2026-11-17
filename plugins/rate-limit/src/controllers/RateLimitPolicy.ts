import { createHash } from 'node:crypto'
import type {
  RateLimitAlgorithm,
  RateLimitConfig,
  RateLimitHeaderPolicy,
  RateLimitMissingKeyMode,
  RateLimitOptions,
  RateLimitProxyHeader
} from '../types/rateLimit'
import { RateLimitHeaders } from './RateLimitHeaders'

/** ASCII imprimível: o que cabe numa sf-string (RFC 9651 §3.3.3). */
const PRINTABLE_ASCII = /^[\x20-\x7E]+$/

/**
 * Política compilada: limite, janela, algoritmo, nome e o namespace dos
 * contadores. A global usa `global`; cada rota com `.rateLimit({...})` tem o
 * próprio namespace (substitui a global, não soma) e, sem `name`, um nome
 * próprio derivado da rota.
 */
export class RateLimitPolicy implements RateLimitHeaderPolicy {
  /** Defaults do plugin (`app.use(rateLimitPlugin, { ... })` sobrescreve campo a campo). Congelado: compartilhado por todos os apps. */
  static readonly DEFAULTS: Readonly<RateLimitConfig> = Object.freeze({
    limit: 60,
    window: 60_000,
    algorithm: 'fixed-window',
    name: 'default',
    headers: 'draft-11',
    legacyHeaders: false,
    trustProxy: false,
    proxyHeader: 'x-forwarded-for',
    ipv6Subnet: 56,
    staggerWindows: true,
    message: 'Too many requests, please try again later.',
    failOpen: true,
    onMissingKey: 'shared'
  })

  static readonly ALGORITHMS: readonly RateLimitAlgorithm[] = Object.freeze(['fixed-window', 'sliding-window'])
  static readonly PROXY_HEADERS: readonly RateLimitProxyHeader[] = Object.freeze(['x-forwarded-for', 'forwarded'])
  static readonly MISSING_KEY_MODES: readonly RateLimitMissingKeyMode[] = Object.freeze(['shared', 'reject', 'allow'])

  readonly limit: number
  readonly windowMs: number
  readonly algorithm: RateLimitAlgorithm
  readonly name: string
  readonly keyGenerator: RateLimitOptions['keyGenerator']
  readonly namespace: string
  readonly quotedName: string
  readonly windowSeconds: number | undefined
  /** Namespace escapado: nunca contém `|`, o separador do `bucketKey`. */
  readonly #prefix: string

  private constructor(options: Required<Omit<RateLimitOptions, 'keyGenerator'>> & Pick<RateLimitOptions, 'keyGenerator'>, namespace: string) {
    this.limit = options.limit
    this.windowMs = options.window
    this.algorithm = options.algorithm
    this.name = options.name
    this.keyGenerator = options.keyGenerator
    this.namespace = namespace
    // Fixos por política: calculados uma vez, não a cada requisição.
    this.quotedName = RateLimitHeaders.sfString(options.name)
    // `w` (draft-ietf-httpapi-ratelimit-headers) é um inteiro em segundos: omitido se arredondaria.
    this.windowSeconds = options.window % 1_000 === 0 ? options.window / 1_000 : undefined
    this.#prefix = RateLimitPolicy.escape(namespace)
  }

  /**
   * Política a partir da base (config global) e, opcionalmente, do override
   * da rota: `algorithm` e `keyGenerator` omitidos herdam da base; `name`
   * omitido vira `<nome base>:<rota>`, para duas políticas não dividirem um nome.
   *
   * Espera opções **já validadas** (não valida de novo): a config global passa
   * por `validateConfig` no construtor do `RateLimiter`, e as da rota por
   * `validate` em `.rateLimit(...)`. Chamando direto, valide antes com `validate`.
   */
  static from(base: RateLimitOptions, override?: RateLimitOptions, namespace = 'global'): RateLimitPolicy {
    const source = override ?? base
    const baseName = base.name ?? RateLimitPolicy.DEFAULTS.name
    const options = {
      limit: source.limit,
      window: source.window,
      algorithm: source.algorithm ?? base.algorithm ?? RateLimitPolicy.DEFAULTS.algorithm,
      name: source.name ?? (override ? RateLimitPolicy.deriveName(baseName, namespace) : baseName),
      keyGenerator: source.keyGenerator ?? base.keyGenerator
    }
    return new RateLimitPolicy(options, namespace)
  }

  /**
   * Nome de uma política de rota sem `name`: `<base>:<métodos>:<path>`, ou
   * `<base>:<hash>` quando o path tem caracteres fora do ASCII imprimível.
   */
  static deriveName(baseName: string, namespace: string): string {
    const label = namespace.replace(/^route:/, '')
    const name = `${baseName}:${label}`
    return PRINTABLE_ASCII.test(name)
      ? name
      : `${baseName}:${createHash('sha256').update(namespace).digest('base64url').slice(0, 12)}`
  }

  /** Lança `TypeError` se `limit`, `window`, `algorithm`, `name` ou `keyGenerator` forem inválidos. */
  static validate(options: RateLimitOptions): void {
    const { limit, window, algorithm, name, keyGenerator } = options
    if (!Number.isInteger(limit) || limit < 0) {
      throw new TypeError(`rate-limit: "limit" must be an integer >= 0 (received ${String(limit)})`)
    }
    if (typeof window !== 'number' || !Number.isFinite(window) || window <= 0) {
      throw new TypeError(`rate-limit: "window" must be a finite number of milliseconds > 0 (received ${String(window)})`)
    }
    if (algorithm !== undefined && !RateLimitPolicy.ALGORITHMS.includes(algorithm)) {
      throw new TypeError(`rate-limit: "algorithm" must be one of ${RateLimitPolicy.ALGORITHMS.join(', ')} (received ${String(algorithm)})`)
    }
    if (name !== undefined && (typeof name !== 'string' || !PRINTABLE_ASCII.test(name))) {
      throw new TypeError('rate-limit: "name" must be a non-empty string of printable ASCII characters')
    }
    if (keyGenerator !== undefined && typeof keyGenerator !== 'function') {
      throw new TypeError('rate-limit: "keyGenerator" must be a function')
    }
  }

  /** Valida a config inteira do plugin (política global + opções gerais). */
  static validateConfig(config: RateLimitConfig): void {
    RateLimitPolicy.validate(config)
    const { headers, legacyHeaders, trustProxy, proxyHeader, ipv6Subnet, staggerWindows, message, failOpen, onMissingKey, store, skip, clock } = config
    if (headers !== false && headers !== 'draft-11' && headers !== 'draft-6') {
      throw new TypeError(`rate-limit: "headers" must be 'draft-11', 'draft-6' or false (received ${String(headers)})`)
    }
    if (typeof trustProxy !== 'boolean' && !(Number.isInteger(trustProxy) && trustProxy >= 0)) {
      throw new TypeError('rate-limit: "trustProxy" must be a boolean or an integer >= 0 (number of trusted proxies)')
    }
    if (!RateLimitPolicy.PROXY_HEADERS.includes(proxyHeader)) {
      throw new TypeError(`rate-limit: "proxyHeader" must be one of ${RateLimitPolicy.PROXY_HEADERS.join(', ')} (received ${String(proxyHeader)})`)
    }
    if (!RateLimitPolicy.MISSING_KEY_MODES.includes(onMissingKey)) {
      throw new TypeError(`rate-limit: "onMissingKey" must be one of ${RateLimitPolicy.MISSING_KEY_MODES.join(', ')} (received ${String(onMissingKey)})`)
    }
    if (ipv6Subnet !== false && !(Number.isInteger(ipv6Subnet) && ipv6Subnet >= 1 && ipv6Subnet <= 128)) {
      throw new TypeError('rate-limit: "ipv6Subnet" must be an integer between 1 and 128, or false')
    }
    for (const [option, value] of [['legacyHeaders', legacyHeaders], ['staggerWindows', staggerWindows], ['failOpen', failOpen]] as const) {
      if (typeof value !== 'boolean') throw new TypeError(`rate-limit: "${option}" must be a boolean`)
    }
    if (typeof message !== 'string') throw new TypeError('rate-limit: "message" must be a string')
    const candidate: Partial<Record<'increment' | 'get' | 'reset', unknown>> | undefined = store
    if (candidate !== undefined && !(['increment', 'get', 'reset'] as const).every((method) => typeof candidate[method] === 'function')) {
      throw new TypeError('rate-limit: "store" must implement increment(), get() and reset()')
    }
    if (skip !== undefined && typeof skip !== 'function') throw new TypeError('rate-limit: "skip" must be a function')
    if (clock !== undefined && typeof clock !== 'function') throw new TypeError('rate-limit: "clock" must be a function')
  }

  /**
   * Chave do contador: `<namespace>|<cliente>|<índice da janela>`, com namespace
   * e cliente escapados, então pares (rota, cliente) diferentes nunca caem no
   * mesmo contador.
   */
  bucketKey(clientKey: string, windowIndex: number): string {
    return `${this.#prefix}|${RateLimitPolicy.escape(clientKey)}|${windowIndex}`
  }

  /** `%` → `%25` e `|` → `%7C`: injetivo e nunca lança (ao contrário de `encodeURIComponent` com surrogates soltos). */
  static escape(value: string): string {
    return value.replaceAll('%', '%25').replaceAll('|', '%7C')
  }
}
