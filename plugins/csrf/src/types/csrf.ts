import type { AnyAsterRequest } from '@asterflow/request'
import type { CookieSameSite } from '@asterflow/cookie'

/**
 * Requisição de qualquer runtime recebida por `sessionId`/`session`.
 * @deprecated Use `AnyAsterRequest` de `@asterflow/request` (mesmo tipo).
 */
export type CsrfRequestInstance = AnyAsterRequest

/** Modo de token: cookie assinado (stateless) ou token guardado na sessão. */
export type CsrfMode = 'double-submit' | 'synchronizer'

/** `strict`: sem `Origin` e sem `Referer` rejeita; `lenient`: o token decide. */
export type CsrfOriginCheck = 'strict' | 'lenient'

/** Interface mínima de sessão (ex.: `@asterflow/session`), detectada em runtime. */
export interface CsrfSessionStore {
  get(key: string): unknown
  set(key: string, value: unknown): void
}

/** Atributos do cookie do token (double-submit). */
export interface CsrfCookieOptions {
  /** Padrão: `__Host-csrf` com `secure`, senão `csrf`. */
  name?: string
  path?: string
  sameSite?: Exclude<CookieSameSite, boolean | 'none' | 'None'>
  secure?: boolean
  httpOnly?: boolean
  /** Segundos; sem valor é um cookie de sessão do navegador. */
  maxAge?: number
}

/** Opções que uma rota pode sobrescrever com `.csrf({...})`. */
export interface CsrfRouteOptions {
  header?: string
  bodyField?: string | false
  /** Origens exatas ou RegExps (sempre ancoradas inteiras: `^(?:...)$`). */
  trustedOrigins?: readonly (string | RegExp)[]
  originCheck?: CsrfOriginCheck | false
  fetchMetadata?: boolean
}

/** Config do plugin (`app.use(csrfPlugin, config)`). */
export interface CsrfConfig extends CsrfRouteOptions {
  mode?: CsrfMode
  /** Obrigatório no modo `double-submit`; `[0]` assina, todos verificam (rotação). */
  secrets?: string | readonly string[]
  cookie?: CsrfCookieOptions
  /** Métodos seguros (RFC 9110 §9.2.1) que nunca são verificados. */
  ignoredMethods?: readonly string[]
  /** Identificador de sessão ao qual o token double-submit fica preso (HMAC). */
  sessionId?: (request: AnyAsterRequest) => string | undefined
  /**
   * Silencia o aviso de tokens double-submit sem `sessionId` (só assinados,
   * não presos à sessão). Use apenas se ninguém puder plantar cookies no domínio.
   */
  allowUnboundTokens?: boolean
  /**
   * Origem(ns) pública(s) do próprio app (`https://app.example.com`). Com ela a
   * comparação é por origem completa (esquema + host + porta, RFC 6454); sem
   * ela, fallback: só host:porta do header `Host`.
   */
  selfOrigin?: string | readonly string[]
  /** Resolve a sessão do modo `synchronizer`; padrão: `request.session` com `get`/`set`. */
  session?: (request: AnyAsterRequest) => CsrfSessionStore | undefined
  /** Chave do token na sessão (modo `synchronizer`). */
  sessionKey?: string
  /** Bytes aleatórios do token. */
  tokenBytes?: number
  /**
   * Limite (bytes) da leitura do corpo feita para achar o token. Aplicado ao
   * limite do core (`request.maxBodyBytes`) só nessa leitura, e nunca acima do
   * limite do app. Corpo acima do limite (inclusive chunked, contado em bytes)
   * ou já entregue em streaming não é inspecionado: o token precisa vir no header.
   */
  maxBodyBytes?: number
  /**
   * Mascara o token devolvido por `csrfToken()` a cada chamada
   * (`base64url(pad + token XOR pad)`, como Django/OWASP) para mitigar BREACH
   * quando o token vai numa página HTTPS comprimida. O plugin desmascara antes
   * de comparar; tokens sem máscara continuam aceitos.
   */
  mask?: boolean
}

/** Códigos estáveis das respostas de erro do plugin. */
export const CSRF_FAILURE_CODES = Object.freeze({
  TOKEN_MISSING: 'CSRF_TOKEN_MISSING',
  TOKEN_INVALID: 'CSRF_TOKEN_INVALID',
  TOKEN_MALFORMED: 'CSRF_TOKEN_MALFORMED',
  ORIGIN_MISMATCH: 'CSRF_ORIGIN_MISMATCH',
  FETCH_SITE_REJECTED: 'CSRF_FETCH_SITE_REJECTED',
  SESSION_MISSING: 'CSRF_SESSION_MISSING'
} as const)

export type CsrfFailureCode = typeof CSRF_FAILURE_CODES[keyof typeof CSRF_FAILURE_CODES]

/** Motivo de uma rejeição (vira `errorBody(status, code, message)`). */
export interface CsrfFailure {
  readonly status: 403 | 500
  readonly code: CsrfFailureCode
  readonly message: string
}

/** As rejeições do plugin (instâncias congeladas, únicas fonte de verdade). @internal */
export class CsrfFailures {
  static readonly TOKEN_MISSING: CsrfFailure = CsrfFailures.#make(403, CSRF_FAILURE_CODES.TOKEN_MISSING, 'CSRF token missing')
  /** Mesmo código de `TOKEN_MISSING`, mas diz por que o corpo não foi lido. */
  static readonly BODY_NOT_INSPECTED: CsrfFailure = CsrfFailures.#make(403, CSRF_FAILURE_CODES.TOKEN_MISSING, 'CSRF token missing: body not inspected (over the body limit or already streamed); send the token in the header')
  static readonly TOKEN_INVALID: CsrfFailure = CsrfFailures.#make(403, CSRF_FAILURE_CODES.TOKEN_INVALID, 'CSRF token invalid')
  static readonly TOKEN_MALFORMED: CsrfFailure = CsrfFailures.#make(403, CSRF_FAILURE_CODES.TOKEN_MALFORMED, 'CSRF token malformed')
  static readonly ORIGIN_MISMATCH: CsrfFailure = CsrfFailures.#make(403, CSRF_FAILURE_CODES.ORIGIN_MISMATCH, 'Request origin is not allowed')
  static readonly FETCH_SITE_REJECTED: CsrfFailure = CsrfFailures.#make(403, CSRF_FAILURE_CODES.FETCH_SITE_REJECTED, 'Cross-site request rejected')
  static readonly SESSION_MISSING: CsrfFailure = CsrfFailures.#make(500, CSRF_FAILURE_CODES.SESSION_MISSING, 'CSRF synchronizer mode requires a session')

  static #make(status: CsrfFailure['status'], code: CsrfFailureCode, message: string): CsrfFailure {
    return Object.freeze({ status, code, message })
  }
}

/** Códigos de `CsrfError` (configuração/uso). */
export type CsrfErrorCode = 'SECRET_MISSING' | 'SESSION_MISSING' | 'INVALID_CONFIG' | 'STATE_MISSING'

/** Chaves da config que sempre têm valor padrão. */
export type CsrfDefaultKeys = 'mode' | 'header' | 'bodyField' | 'ignoredMethods' | 'trustedOrigins' | 'fetchMetadata' | 'originCheck' | 'sessionKey' | 'tokenBytes' | 'maxBodyBytes' | 'mask'

/** Valores padrão da config (todos presentes, somente leitura). */
export type CsrfDefaults = Readonly<Required<Pick<CsrfConfig, CsrfDefaultKeys>>>

export const DEFAULT_CSRF_CONFIG: CsrfDefaults = Object.freeze({
  mode: 'double-submit',
  header: 'x-csrf-token',
  bodyField: '_csrf',
  ignoredMethods: Object.freeze(['GET', 'HEAD', 'OPTIONS', 'TRACE']),
  trustedOrigins: Object.freeze([]),
  fetchMetadata: true,
  originCheck: 'lenient',
  sessionKey: '_csrf',
  tokenBytes: 32,
  maxBodyBytes: 1024 * 1024,
  mask: false
} satisfies CsrfDefaults)
