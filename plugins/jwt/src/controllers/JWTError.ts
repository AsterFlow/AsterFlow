import { errorBody, type AsterResponse } from '@asterflow/response'
import { JWTErrorCodes, type JWTErrorCode, type JWTPublicCode } from '../types/jwt'
import { AuthChallenge } from './AuthChallenge'
import { BearerToken } from './BearerToken'

const C = JWTErrorCodes

/** Visão pública e segura de um `JWTError` (nunca inclui `error.message`). */
export interface JWTPublicError {
  status: number
  publicCode: JWTPublicCode
  message: string
}

export interface JWTErrorResponseOptions<P extends string = JWTPublicCode> {
  realm: string
  scopes?: readonly string[]
  /**
   * `Retry-After` do 503 em segundos (padrão `JWTError.RETRY_AFTER`). `false` não escreve o header
   * e preserva um já definido (ex.: pelo rate-limit). Número fora de `delay-seconds` (RFC 9110
   * §10.2.3: inteiro seguro >= 0) também é omitido, sem lançar.
   */
  retryAfter?: number | false
  /**
   * Desafio pronto (ex.: `AuthChallenge.build(...)`); array é unido por `, ` (entradas em branco são
   * descartadas). Substitui o Bearer gerado em 400/401 e em 403 `INSUFFICIENT_SCOPE`. Se o resultado
   * for vazio (ex.: `''`, `['']`) ou tiver CR/LF/NUL, lança `JWTError` `INTERNAL` (erro de configuração)
   * antes de escrever status ou headers — só nos status que usam o desafio (400, 401, 403
   * `INSUFFICIENT_SCOPE`); 503/500 ignoram o desafio e seguem normais — nunca troca por um Bearer (esquema que o recurso talvez não
   * aceite, RFC 9110 §11.6.1). `false` ou `[]` omitem o `WWW-Authenticate`. Em 401 isso viola RFC 9110
   * §15.5.2 (que exige o desafio): é escolha do chamador (ex.: 401 de sessão/cookie sem esquema HTTP).
   */
  challenge?: string | readonly string[] | false
  /** Substitui o `publicCode` do corpo (aceita códigos próprios, ex.: `UNAVAILABLE`; controles são removidos). */
  publicCode?: P
  /** Substitui a mensagem do corpo; controles (CR/LF/NUL...) são removidos. */
  message?: string
  /**
   * Usa `message` também como `error_description` do Bearer gerado (opt-in; padrão: mensagem fixa).
   * Só tem efeito junto com `message`; sem ela o `error_description` continua a mensagem fixa.
   */
  describe?: boolean
}

/**
 * Erro tipado do JWT. `code` é o motivo exato (para logs e testes); a resposta
 * HTTP só expõe `publicCode` com uma mensagem fixa, sem dados do token.
 */
export class JWTError extends Error {
  override readonly name = 'JWTError'

  /** Status HTTP por código. */
  static readonly STATUS: Readonly<Record<JWTErrorCode, number>> = {
    [C.TOKEN_MISSING]: 401,
    [C.TOKEN_MALFORMED]: 401,
    [C.ALG_NOT_ALLOWED]: 401,
    [C.ALG_UNSUPPORTED]: 401,
    [C.SIGNATURE_INVALID]: 401,
    [C.TOKEN_EXPIRED]: 401,
    [C.TOKEN_NOT_YET_VALID]: 401,
    [C.TOKEN_TOO_OLD]: 401,
    [C.CLAIM_MISSING]: 401,
    [C.CLAIM_INVALID]: 401,
    [C.TYP_INVALID]: 401,
    [C.CRIT_UNSUPPORTED]: 401,
    [C.TOKEN_REVOKED]: 401,
    [C.KEY_NOT_FOUND]: 401,
    [C.JWKS_MULTIPLE_KEYS]: 401,
    [C.JWKS_UNAVAILABLE]: 503,
    [C.INVALID_REQUEST]: 400,
    [C.INSUFFICIENT_SCOPE]: 403,
    [C.FORBIDDEN]: 403,
    [C.KEY_INVALID]: 500,
    [C.KEY_TOO_SHORT]: 500,
    [C.KEY_ALG_MISMATCH]: 500,
    [C.SIGNING_KEY_MISSING]: 500,
    [C.PAYLOAD_INVALID]: 500,
    [C.INTERNAL]: 500
  }

  /** Código público por código interno. */
  static readonly PUBLIC: Readonly<Record<JWTErrorCode, JWTPublicCode>> = {
    [C.TOKEN_MISSING]: 'TOKEN_MISSING',
    [C.TOKEN_MALFORMED]: 'TOKEN_INVALID',
    [C.ALG_NOT_ALLOWED]: 'TOKEN_INVALID',
    [C.ALG_UNSUPPORTED]: 'TOKEN_INVALID',
    [C.SIGNATURE_INVALID]: 'TOKEN_INVALID',
    [C.TOKEN_EXPIRED]: 'TOKEN_EXPIRED',
    [C.TOKEN_NOT_YET_VALID]: 'TOKEN_INVALID',
    [C.TOKEN_TOO_OLD]: 'TOKEN_INVALID',
    [C.CLAIM_MISSING]: 'TOKEN_INVALID',
    [C.CLAIM_INVALID]: 'TOKEN_INVALID',
    [C.TYP_INVALID]: 'TOKEN_INVALID',
    [C.CRIT_UNSUPPORTED]: 'TOKEN_INVALID',
    [C.TOKEN_REVOKED]: 'TOKEN_INVALID',
    [C.KEY_NOT_FOUND]: 'TOKEN_INVALID',
    [C.JWKS_MULTIPLE_KEYS]: 'TOKEN_INVALID',
    [C.JWKS_UNAVAILABLE]: 'JWKS_UNAVAILABLE',
    [C.INVALID_REQUEST]: 'INVALID_REQUEST',
    [C.INSUFFICIENT_SCOPE]: 'INSUFFICIENT_SCOPE',
    [C.FORBIDDEN]: 'FORBIDDEN',
    [C.KEY_INVALID]: 'INTERNAL',
    [C.KEY_TOO_SHORT]: 'INTERNAL',
    [C.KEY_ALG_MISMATCH]: 'INTERNAL',
    [C.SIGNING_KEY_MISSING]: 'INTERNAL',
    [C.PAYLOAD_INVALID]: 'INTERNAL',
    [C.INTERNAL]: 'INTERNAL'
  }

  /** Mensagens fixas do corpo HTTP (e do `error_description`): sem `"` nem `\`. */
  static readonly MESSAGES: Readonly<Record<JWTPublicCode, string>> = {
    TOKEN_MISSING: 'Authentication required',
    TOKEN_EXPIRED: 'The access token expired',
    TOKEN_INVALID: 'The access token is invalid',
    INVALID_REQUEST: 'Malformed authorization request',
    INSUFFICIENT_SCOPE: 'The access token lacks the required scope',
    FORBIDDEN: 'Access denied',
    JWKS_UNAVAILABLE: 'Authentication service unavailable',
    INTERNAL: 'Internal server error'
  }

  /** `Retry-After` padrão (s) do 503: o cliente não repete na hora durante uma queda do IdP. */
  static readonly RETRY_AFTER = 30

  constructor(message: string, readonly code: JWTErrorCode, options?: { cause?: unknown }) {
    super(message, options)
  }

  /** Converte qualquer erro em `JWTError` (desconhecidos viram `INTERNAL`). */
  static from(error: unknown): JWTError {
    return error instanceof JWTError ? error : new JWTError('Unexpected error', C.INTERNAL, { cause: error })
  }

  get status(): number {
    return JWTError.STATUS[this.code]
  }

  get publicCode(): JWTPublicCode {
    return JWTError.PUBLIC[this.code]
  }

  /** Status, código público e mensagem fixa: o que pode ir ao cliente. */
  toPublic(): JWTPublicError {
    const publicCode = this.publicCode
    return { status: this.status, publicCode, message: JWTError.MESSAGES[publicCode] }
  }

  /** Remove todos os controles da mensagem do chamador: corpo e headers nunca recebem CR/LF/NUL. */
  static #clean(message: string): string {
    // eslint-disable-next-line no-control-regex
    return String(message).replace(/[\x00-\x1f\x7f]/g, '')
  }

  /**
   * Só status e headers (sem corpo, sem flush): 401 com `WWW-Authenticate: Bearer` (sem `error`
   * quando não havia credencial), 400 `invalid_request`, 403 `insufficient_scope`, 503 com
   * `Retry-After` (RFC 9110 §10.2.3) e 500. Permite ao chamador enviar o próprio corpo.
   */
  applyHeaders(
    response: AsterResponse,
    { realm, scopes, retryAfter = JWTError.RETRY_AFTER, challenge, message: override, describe }: JWTErrorResponseOptions<string>
  ): AsterResponse {
    const { status } = this
    const message = describe && override !== undefined ? JWTError.#clean(override) : this.toPublic().message
    const suppress = challenge === false || (Array.isArray(challenge) && challenge.length === 0)
    const joined = challenge === undefined || challenge === false ? undefined : [challenge].flat().filter(entry => entry.trim() !== '').join(', ')
    // Entradas em branco são descartadas (RFC 9110 §5.6.1: sem elementos vazios na lista).
    // Desafio explícito vazio ou com CR/LF/NUL é erro de configuração: lança antes de qualquer escrita,
    // mas só nos status que usam o desafio (400, 401, 403 insufficient_scope); 503/500 seguem normais.
    const custom = suppress ? undefined : joined
    const set = (generate: () => string) => {
      if (suppress) return
      if (custom !== undefined && !AuthChallenge.isSafe(custom)) {
        throw new JWTError('Unsafe WWW-Authenticate challenge', C.INTERNAL)
      }
      response.setHeader('WWW-Authenticate', custom ?? generate())
    }

    switch (status) {
    case 401: {
      const error = this.code === C.TOKEN_MISSING ? undefined : 'invalid_token'
      set(() => BearerToken.challenge({ realm, error, description: error && message }))
      break
    }
    case 400:
      set(() => BearerToken.challenge({ realm, error: 'invalid_request', description: message }))
      break
    case 403:
      // RFC 6750 §3.1: em 403 só `insufficient_scope` carrega desafio (custom ou gerado).
      if (this.code === C.INSUFFICIENT_SCOPE) {
        set(() => BearerToken.challenge({ realm, error: 'insufficient_scope', description: message, scope: scopes?.join(' ') }))
      }
      break
    case 503:
      if (JWTError.isDelaySeconds(retryAfter)) response.setHeader('Retry-After', String(retryAfter))
      break
    }
    return response.status(status)
  }

  /** `delay-seconds` válido (RFC 9110 §10.2.3): inteiro seguro >= 0. Fonte única da checagem. */
  static isDelaySeconds(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0
  }

  /**
   * Resposta HTTP completa (RFC 6750 §3): `applyHeaders()` e depois o corpo `errorBody`, com
   * `publicCode`/`message` opcionalmente substituídos pelo chamador.
   */
  toResponse<P extends string = JWTPublicCode>(response: AsterResponse, options: JWTErrorResponseOptions<P>): AsterResponse {
    const { status, publicCode, message } = this.toPublic()
    const text = options.message === undefined ? message : JWTError.#clean(options.message)
    // Passa a mensagem já limpa: `#clean` é idempotente, então a segunda limpeza
    // feita por `applyHeaders` (com `describe`) é inofensiva.
    const applied = options.message === undefined ? options : { ...options, message: text }
    return this.applyHeaders(response, applied).send(errorBody(status, options.publicCode === undefined ? publicCode : JWTError.#clean(options.publicCode), text))
  }
}
