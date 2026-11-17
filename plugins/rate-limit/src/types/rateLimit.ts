// Somente tipos: importado via `import type`/`export type *`, nunca carregado em runtime.
import type { Runtime } from '@asterflow/adapter'
import type { AsterRequest } from '@asterflow/request'

/** Valor síncrono ou assíncrono (local: não faz parte da API pública). */
type Awaitable<T> = T | Promise<T>

/** `fixed-window`: contador por janela. `sliding-window`: aproximação ponderada (Cloudflare). */
export type RateLimitAlgorithm = 'fixed-window' | 'sliding-window'

/** `draft-11`: `RateLimit-Policy` + `RateLimit` (IETF atual). `draft-6`: `RateLimit-Limit/Remaining/Reset`. */
export type RateLimitHeaderFormat = 'draft-11' | 'draft-6' | false

/** Header de proxy lido com `trustProxy` (somente ele: nunca há fallback para o outro). */
export type RateLimitProxyHeader = 'x-forwarded-for' | 'forwarded'

/**
 * Requisição cujo endereço o resolvedor padrão não achou: `shared` conta todas
 * num contador comum, `reject` responde 400 e `allow` deixa passar sem limite.
 */
export type RateLimitMissingKeyMode = 'shared' | 'reject' | 'allow'

/** Request recebido por `keyGenerator` e `skip` (qualquer runtime). */
export type RateLimitRequest = AsterRequest<Runtime>

/**
 * Armazenamento de contadores com TTL. Basta um contador atômico: Redis
 * implementa com `INCR` + `PEXPIRE key ttl NX`.
 */
export interface RateLimitStore {
  /** +1 atômico. Chave nova ou expirada começa em 1 com o TTL dado. Retorna o novo total (inteiro >= 1, senão é falha do store). */
  increment(key: string, ttlMs: number): Awaitable<number>
  /** Total atual (inteiro >= 0), ou `undefined` se a chave não existe/expirou. */
  get(key: string): Awaitable<number | undefined>
  /** Remove a chave. */
  reset(key: string): Awaitable<void>
}

/** Política de uma rota (`.rateLimit({...})`) e base da config global. */
export interface RateLimitOptions {
  /** Requisições permitidas por janela (inteiro >= 0). */
  limit: number
  /** Duração da janela em ms (> 0, finito). */
  window: number
  algorithm?: RateLimitAlgorithm
  /**
   * Nome da política nos headers `draft-11` (ASCII imprimível). Numa rota sem
   * `name`, é derivado do nome global + rota (ex.: `default:get:/login`).
   */
  name?: string
  /** Chave do cliente; `undefined`/`''` deixa a requisição passar sem limite. */
  keyGenerator?: (request: RateLimitRequest) => Awaitable<string | undefined>
}

/** Subconjunto estrutural de `RouteEntry` lido pelo limiter. */
export interface RateLimitRoute {
  readonly path: string
  readonly methods: readonly string[]
  readonly route: { readonly extensions: { readonly rateLimit?: RateLimitOptions | false } }
}

export interface RateLimitConfig extends Required<Omit<RateLimitOptions, 'keyGenerator'>> {
  keyGenerator?: RateLimitOptions['keyGenerator']
  /** `true` pula a requisição: nada é contado e nenhum header é enviado. */
  skip?: (request: RateLimitRequest, route?: RateLimitRoute) => Awaitable<boolean>
  /** Padrão: um `MemoryStore` novo por app (criado no `listen()`). */
  store?: RateLimitStore
  headers: RateLimitHeaderFormat
  /** Também envia `X-RateLimit-Limit/Remaining/Reset`. */
  legacyHeaders: boolean
  /** `true`: confia em toda a lista do header de proxy. Número: quantidade de proxies confiáveis. */
  trustProxy: boolean | number
  /** Header que o proxy escreve; precisa bater com o proxy (o outro é ignorado). */
  proxyHeader: RateLimitProxyHeader
  /** Prefixo IPv6 usado como chave (bits), ou `false` para o endereço inteiro. */
  ipv6Subnet: number | false
  /**
   * `true`: cada cliente tem a janela deslocada por um hash da chave, então as
   * cotas não renovam todas no mesmo instante. `false`: janelas alinhadas à época.
   */
  staggerWindows: boolean
  message: string
  /** `true`: erro no store/`skip`/`keyGenerator` é logado e a requisição passa. `false`: responde 503. */
  failOpen: boolean
  /**
   * Sem endereço do cliente (e sem `keyGenerator`). Padrão `shared`: nunca
   * deixa passar sem contar. Um `keyGenerator` que devolve `undefined` é
   * isenção deliberada e não passa por aqui.
   */
  onMissingKey: RateLimitMissingKeyMode
  /** Relógio em ms (padrão `Date.now`). */
  clock?: () => number
}

/** Resultado de uma contagem; também publicado em `request.rateLimit`. */
export interface RateLimitResult {
  key: string
  /** Nome da política. */
  policy: string
  /** Namespace dos contadores da política (`global` ou `route:<métodos>:<path>`); identifica o contador em `reset(result)`. */
  namespace: string
  limit: number
  remaining: number
  /** Hits na janela atual (inclusive este). */
  count: number
  /** ms até a cota renovar (igual a `retryAfterMs` quando recusado). */
  resetMs: number
  /** ms até a próxima tentativa poder passar; 0 quando permitido. */
  retryAfterMs: number
  allowed: boolean
}

/** Opções de header fixas por app. */
export interface RateLimitHeaderOptions {
  headers: RateLimitHeaderFormat
  legacyHeaders: boolean
}

/** Dados da política usados nos headers (pré-calculados uma vez por política). */
export interface RateLimitHeaderPolicy {
  /** Nome já como sf-string (`"default"`). */
  readonly quotedName: string
  /** Janela em segundos inteiros, ou `undefined` quando não é um número inteiro de segundos (`w` é omitido). */
  readonly windowSeconds: number | undefined
}

export interface MemoryStoreOptions {
  clock?: () => number
  /** Intervalo mínimo entre varreduras de chaves expiradas (ms, finito >= 0). Padrão 60 000. */
  sweepIntervalMs?: number
  /** Máximo de entradas examinadas por chamada durante uma varredura (inteiro >= 1). Padrão 1 000. */
  sweepBatchSize?: number
  /**
   * Máximo de chaves guardadas (inteiro >= 1). Padrão 100 000. Ao atingir, sai
   * uma expirada (se houver entre as mais antigas) ou a mais antiga viva, cuja
   * cota recomeça do zero.
   */
  maxKeys?: number
  /**
   * Chamado a cada despejo de uma chave **viva** (sinal de `maxKeys` pequeno ou
   * rotação de chaves). Sem ele, um `process.emitWarning` é emitido uma vez.
   */
  onLiveEviction?: (key: string) => void
}

export interface ClientAddressOptions {
  trustProxy: boolean | number
  ipv6Subnet: number | false
  /** Padrão `'x-forwarded-for'`. */
  proxyHeader?: RateLimitProxyHeader
}
