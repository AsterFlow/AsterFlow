import type { AnyAsterRequest, PluginLogger } from '@asterflow/plugin'

/** Requisição vista pelo plugin (qualquer runtime): o `AnyAsterRequest` do core. */
export type CorsRequest = AnyAsterRequest

/**
 * Decide se `origin` (o cabeçalho `Origin` exatamente como enviado) é aceita.
 * Pode ser assíncrona; lançar/rejeitar ou passar de `matcherTimeoutMs` conta
 * como recusa (e é logado). Só recebe origens sintaticamente válidas.
 */
export type CorsOriginMatcher = (origin: string, request: CorsRequest) => boolean | PromiseLike<boolean>

/**
 * - `'*'`: qualquer origem (inválido com `credentials`: liste as origens ou use `true`).
 * - `true`: reflete qualquer origem, inclusive `null` (opt-in explícito à reflexão).
 * - `string`: uma origem serializada (`https://app.example.com`) ou `'null'`.
 * - `RegExp`: testada contra a origem inteira (ancore com `^...$`).
 * - lista de strings/RegExp, ou uma função (`CorsOriginMatcher`).
 */
export type CorsOrigin = true | string | RegExp | readonly (string | RegExp)[] | CorsOriginMatcher

export interface CorsOptions {
  /** Origens permitidas. Padrão: `'*'`. */
  origin: CorsOrigin
  /** Envia `Access-Control-Allow-Credentials: true`. Padrão: `false`. */
  credentials: boolean
  /** Métodos do `Access-Control-Allow-Methods`; `['*']` libera todos. */
  methods: readonly string[]
  /** Cabeçalhos do `Access-Control-Allow-Headers`; `undefined` reflete `Access-Control-Request-Headers`. */
  allowedHeaders?: readonly string[]
  /** Cabeçalhos do `Access-Control-Expose-Headers`. Padrão: `[]`. */
  exposedHeaders: readonly string[]
  /** `Access-Control-Max-Age` em segundos (inteiro >= 0). Omitido por padrão. */
  maxAge?: number
  /** `true`: o preflight segue para a rota `OPTIONS` (ou 404) em vez de ser respondido pelo plugin. */
  preflightContinue: boolean
  /** Status do preflight respondido pelo plugin. Padrão: `204`. */
  optionsSuccessStatus: 200 | 204
  /** Responde `Access-Control-Allow-Private-Network: true` quando pedido (Private Network Access). */
  allowPrivateNetwork: boolean
  /** Tempo máximo (ms, inteiro > 0) de um matcher assíncrono de `origin`; estourar recusa a origem. Padrão: `5000`. */
  matcherTimeoutMs?: number
}

/** Opções de `.cors(...)` numa rota: sobrescrevem as globais, ou `false` desliga o CORS na rota. */
export type CorsRouteOptions = Partial<CorsOptions> | false

/** Cabeçalhos CORS resolvidos para uma requisição (nome canônico => valor). */
export type CorsHeaders = Readonly<Record<string, string>>

/** Logger aceito pela `CorsPolicy` para reportar um matcher que falhou (`app.logger` ou o `logger` de um plugin servem). */
export type CorsLogger = Pick<PluginLogger, 'error'>

/** Resultado de `CorsPolicy.inspect(request)`: congelado e preso ao próprio `request`. */
export interface CorsRequestInfo {
  /** A requisição inspecionada (a mesma usada pelo matcher). */
  readonly request: CorsRequest
  /** Cabeçalhos da requisição (nomes em minúsculas). */
  readonly headers: Readonly<Record<string, string | undefined>>
  /** `OPTIONS` com `Origin` e `Access-Control-Request-Method`. */
  readonly preflight: boolean
  /** Método da rota que vai responder: o `Access-Control-Request-Method` no preflight, senão o da requisição. */
  readonly routeMethod: string
}
