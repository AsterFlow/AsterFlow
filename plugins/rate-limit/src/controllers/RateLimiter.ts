import type { PluginLogger } from '@asterflow/plugin'
import { errorBody, type AsterResponse } from '@asterflow/response'
import type {
  RateLimitConfig,
  RateLimitHeaderOptions,
  RateLimitRequest,
  RateLimitResult,
  RateLimitRoute,
  RateLimitStore
} from '../types/rateLimit'
import { ClientAddress } from './ClientAddress'
import { MemoryStore } from './MemoryStore'
import { RateLimitHeaders } from './RateLimitHeaders'
import { RateLimitPolicy } from './RateLimitPolicy'

/** Argumentos de `RateLimiter.handle` (subconjunto dos args do hook `onRequest`). */
export interface RateLimitHandleArgs {
  request: RateLimitRequest
  response: AsterResponse
  router?: RateLimitRoute
  logger: PluginLogger
}

/**
 * Um limiter por app (criado no `listen()` via `derive('rateLimiter')`):
 * guarda o store, a política global e as políticas compiladas por rota.
 *
 * Janelas de tamanho fixo (`índice = floor((agora + deslocamento) / janela)`),
 * então o store só precisa de um contador com TTL. Com `staggerWindows`, o
 * deslocamento é um hash da chave do cliente: cada cliente renova a cota num
 * instante diferente (sem estouro sincronizado na virada da janela). Todo hit
 * conta, inclusive os recusados.
 */
export class RateLimiter {
  /** Limiter dono de cada resultado publicado em `request.rateLimit` (usado por `request.resetRateLimit()`). */
  static readonly #owners = new WeakMap<RateLimitResult, RateLimiter>()

  readonly config: RateLimitConfig
  readonly store: RateLimitStore
  readonly global: RateLimitPolicy
  /** Opções de header fixas do app (um objeto só, não um por requisição). */
  readonly headerOptions: RateLimitHeaderOptions
  readonly #clock: () => number
  readonly #policies = new WeakMap<RateLimitRoute, RateLimitPolicy | null>()
  /** Políticas por namespace, para `reset(result)` achar o contador certo. Cresce só com as rotas. */
  readonly #namespaces = new Map<string, RateLimitPolicy>()
  #warnedMissingKey = false

  /** Chave do contador compartilhado por requisições sem endereço (`onMissingKey: 'shared'`). Nunca é um IP. */
  static readonly UNKNOWN_KEY = 'unknown'
  /** `Retry-After` (segundos) do 503 de falha de dependência: o cliente espera antes de tentar de novo. */
  static readonly UNAVAILABLE_RETRY_AFTER = 1

  constructor(config: RateLimitConfig) {
    RateLimitPolicy.validateConfig(config)
    this.config = config
    this.#clock = config.clock ?? Date.now
    this.store = config.store ?? new MemoryStore({ clock: this.#clock })
    this.global = RateLimitPolicy.from(config)
    this.headerOptions = Object.freeze({ headers: config.headers, legacyHeaders: config.legacyHeaders })
    this.#namespaces.set(this.global.namespace, this.global)
  }

  /**
   * Zera a cota da requisição, falhando alto: lança se `request.rateLimit`
   * existe mas não veio de um limiter (plugin não registrado). Sem resultado
   * (rota sem limite, `skip`), não faz nada.
   */
  static async reset(request: { rateLimit?: RateLimitResult }): Promise<void> {
    const result = request.rateLimit
    if (!result) return
    const owner = RateLimiter.#owners.get(result)
    if (!owner) throw new Error('rate-limit: request.rateLimit has no owning limiter; is rateLimitPlugin registered?')
    await owner.reset(result)
  }

  /** Limiter que produziu `result` (ou `undefined` se não veio de um limiter). */
  static ownerOf(result: RateLimitResult): RateLimiter | undefined {
    return RateLimiter.#owners.get(result)
  }

  /**
   * Deslocamento estável de `key` dentro da janela (FNV-1a de 32 bits mod janela):
   * espalha a renovação das cotas entre os clientes.
   */
  static offset(key: string, windowMs: number): number {
    let hash = 0x811c9dc5
    for (let index = 0; index < key.length; index++) {
      hash ^= key.charCodeAt(index)
      hash = Math.imul(hash, 0x01000193)
    }
    return (hash >>> 0) % windowMs
  }

  /**
   * ms até um novo hit caber no sliding window (cada hit também conta):
   * - ainda há espaço na janela atual (`count < limit`): espera o peso da
   *   anterior cair: `prev * (W - e') / W + count + 1 <= limit`;
   * - senão: a próxima janela, com a atual como anterior: `count * (W - e') / W + 1 <= limit`.
   */
  static slidingRetry(limit: number, windowMs: number, elapsed: number, count: number, previous: number): number {
    if (limit === 0) return windowMs - elapsed
    if (count < limit && previous > 0) {
      const target = windowMs * (1 - (limit - 1 - count) / previous)
      return Math.max(0, Math.ceil(target - elapsed))
    }
    return Math.ceil(windowMs - elapsed + windowMs * Math.max(0, 1 - (limit - 1) / count))
  }

  /**
   * Política da rota: global sem rota (404) ou sem `.rateLimit()`, `null` com
   * `.rateLimit(false)`, ou a política própria da rota (namespace `route:<métodos>:<path>`).
   */
  policyFor(route?: RateLimitRoute): RateLimitPolicy | null {
    if (!route) return this.global
    let policy = this.#policies.get(route)
    if (policy !== undefined) return policy
    const options = route.route.extensions.rateLimit
    if (options === false) policy = null
    else if (options === undefined) policy = this.global
    else {
      policy = RateLimitPolicy.from(this.config, options, `route:${route.methods.join(',')}:${route.path}`)
      this.#namespaces.set(policy.namespace, policy)
    }
    this.#policies.set(route, policy)
    return policy
  }

  /** Chave padrão: endereço do cliente (ver `ClientAddress`). Síncrono: sem Promise por requisição. */
  resolveKey(request: RateLimitRequest): string | undefined {
    return ClientAddress.resolve(request, this.config)
  }

  /** Conta um hit para `key` e decide se passa. */
  async consume(key: string, policy: RateLimitPolicy = this.global): Promise<RateLimitResult> {
    const { limit, windowMs } = policy
    const { index, elapsed } = this.#window(key, windowMs)
    const untilEnd = windowMs - elapsed
    const sliding = policy.algorithm === 'sliding-window'

    // A janela anterior precisa sobreviver à seguinte inteira no sliding window.
    const count = RateLimiter.#checkCount(await this.store.increment(policy.bucketKey(key, index), sliding ? untilEnd + windowMs : untilEnd), 1, 'increment')

    let estimate = count
    let retryAfterMs = untilEnd
    if (sliding) {
      const previous = RateLimiter.#checkCount((await this.store.get(policy.bucketKey(key, index - 1))) ?? 0, 0, 'get')
      estimate = previous * (untilEnd / windowMs) + count
      retryAfterMs = RateLimiter.slidingRetry(limit, windowMs, elapsed, count, previous)
    }

    const allowed = estimate <= limit
    return {
      key,
      policy: policy.name,
      namespace: policy.namespace,
      limit,
      remaining: Math.max(0, Math.floor(limit - estimate)),
      count,
      // Sliding: o hit atual ainda pesa na janela seguinte inteira; a cota só volta toda após ela.
      resetMs: allowed ? (sliding ? untilEnd + windowMs : untilEnd) : retryAfterMs,
      retryAfterMs: allowed ? 0 : retryAfterMs,
      allowed
    }
  }

  /**
   * Zera a cota (janelas atual e anterior). Com um `RateLimitResult` (ex.:
   * `request.rateLimit`), zera o contador da política que o produziu — inclusive
   * a de uma rota com `.rateLimit({...})`. Com uma chave, usa `policy` (padrão: a global).
   */
  async reset(target: string | RateLimitResult, policy?: RateLimitPolicy): Promise<void> {
    let key: string
    if (typeof target === 'string') {
      key = target
      policy ??= this.global
    } else {
      key = target.key
      policy = this.#namespaces.get(target.namespace)
      if (!policy) throw new TypeError(`rate-limit: unknown policy namespace "${target.namespace}" (result from another limiter?)`)
    }
    const { index } = this.#window(key, policy.windowMs)
    await this.store.reset(policy.bucketKey(key, index))
    await this.store.reset(policy.bucketKey(key, index - 1))
  }

  /**
   * Fluxo do `onRequest`: política → endereço → `skip` → chave → contagem →
   * 429. Retorna a resposta só quando a requisição deve parar aqui. Erros em
   * `skip`, `keyGenerator` ou no store seguem `failOpen`. Os headers saem no
   * `onSend` (`applyHeaders`), então valem para qualquer resposta final.
   */
  async handle({ request, response, router, logger }: RateLimitHandleArgs): Promise<AsterResponse | undefined> {
    const { config } = this
    let policy: RateLimitPolicy | null
    let key: string | undefined
    try {
      policy = this.policyFor(router)
      if (!policy) return undefined
      // Endereço lido ANTES de qualquer await: no Node, `socket.remoteAddress`
      // vira `undefined` quando o cliente fecha a conexão, e um `skip` assíncrono
      // daria tempo para isso (requisição sem chave = sem limite).
      const address = policy.keyGenerator ? undefined : this.resolveKey(request)
      if (await config.skip?.(request, router)) return undefined
      key = policy.keyGenerator ? await policy.keyGenerator(request) : address
    } catch (error) {
      return this.#fail(response, logger, 'Rate limit key resolution failed', 'RATE_LIMIT_KEY_ERROR', error)
    }

    if (!key) {
      if (policy.keyGenerator) {
        // `keyGenerator` sem chave é isenção deliberada (documentada), não falta de endereço.
        logger.debug('keyGenerator returned no key; request not rate limited', { Policy: policy.name })
        return undefined
      }
      const fallback = this.#missingKey(request, response, logger)
      if (typeof fallback !== 'string') return fallback
      key = fallback
    }

    let result: RateLimitResult
    try {
      result = await this.consume(key, policy)
    } catch (error) {
      return this.#fail(response, logger, 'Rate limit store failed', 'RATE_LIMIT_STORE_ERROR', error)
    }

    RateLimiter.#owners.set(result, this)
    request.extend({ rateLimit: result })
    if (result.allowed) return undefined

    logger.debug('Request rate limited', { Key: key, Policy: policy.name, Count: result.count, Limit: result.limit })
    return response.tooManyRequests(errorBody(429, 'RATE_LIMITED', config.message, {
      limit: result.limit,
      windowMs: policy.windowMs,
      retryAfter: RateLimitHeaders.seconds(result.retryAfterMs)
    }))
  }

  /**
   * Fluxo do `onSend`: escreve os headers do `request.rateLimit` produzido por
   * este limiter na resposta que realmente sai (inclui 404, 422, 500, o 429 e
   * respostas trocadas por plugins registrados antes deste).
   */
  applyHeaders(request: RateLimitRequest, response: AsterResponse): void {
    const result = request.rateLimit
    if (!result || RateLimiter.ownerOf(result) !== this) return
    RateLimitHeaders.apply(response, result, this.#namespaces.get(result.namespace)!, this.headerOptions)
  }

  /** Índice e tempo decorrido da janela de `key` agora (com o deslocamento de `staggerWindows`). */
  #window(key: string, windowMs: number): { index: number, elapsed: number } {
    const now = this.#clock() + (this.config.staggerWindows ? RateLimiter.offset(key, windowMs) : 0)
    const index = Math.floor(now / windowMs)
    return { index, elapsed: now - index * windowMs }
  }

  /**
   * Resolvedor padrão sem endereço. Socket já destruído: o cliente foi embora,
   * então a requisição para aqui (499, nunca entregue) em vez de rodar o
   * handler sem contar. Senão segue `onMissingKey`: `shared` conta tudo num
   * contador comum (`UNKNOWN_KEY`), `reject` responde 400 e `allow` deixa passar.
   */
  #missingKey(request: RateLimitRequest, response: AsterResponse, logger: PluginLogger): AsterResponse | string | undefined {
    if (ClientAddress.isClosed(request.raw)) {
      logger.debug('Client closed the connection before its address was read; request dropped')
      // 499 (convenção nginx): rótulo `CLIENT_CLOSED_REQUEST` no core; sem helper dedicado.
      return response.status(499).send(errorBody(499, 'CLIENT_CLOSED_REQUEST', 'Client closed the connection'))
    }
    const mode = this.config.onMissingKey
    if (!this.#warnedMissingKey) {
      this.#warnedMissingKey = true
      logger.warn(`Unable to determine client address; requests without an address are handled with onMissingKey "${mode}"`, {
        Solution: 'Set `trustProxy` behind a reverse proxy, or provide a `keyGenerator`.'
      })
    }
    if (mode === 'allow') return undefined
    if (mode === 'reject') return response.badRequest(errorBody(400, 'RATE_LIMIT_NO_KEY', 'Unable to identify the client'))
    return RateLimiter.UNKNOWN_KEY
  }

  /**
   * Falha de dependência (store, `skip`, `keyGenerator`): loga e, com
   * `failOpen`, deixa passar; senão 503 com `Retry-After` (indisponibilidade
   * temporária, RFC 9110 §10.2.3 e §15.6.4).
   */
  #fail(response: AsterResponse, logger: PluginLogger, message: string, code: string, error: unknown): AsterResponse | undefined {
    logger.error(message, error, { 'Fail Open': this.config.failOpen })
    if (this.config.failOpen) return undefined
    response.setHeader('Retry-After', String(RateLimiter.UNAVAILABLE_RETRY_AFTER))
    return response.serviceUnavailable(errorBody(503, code, 'Rate limit unavailable'))
  }

  /**
   * Valida o total devolvido pelo store (ex.: Redis devolvendo string): fora de
   * um inteiro seguro >= `min`, lança `TypeError`, tratado como falha do store.
   */
  static #checkCount(value: unknown, min: number, method: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
      throw new TypeError(`rate-limit: store.${method}() must return an integer >= ${min} (received ${typeof value} ${String(value)})`)
    }
    return value
  }
}
