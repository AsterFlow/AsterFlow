import { CookieParser } from '@asterflow/cookie'
import { errorBody, type AsterResponse } from '@asterflow/response'
import { BodyTooLargeError, type AnyAsterRequest } from '@asterflow/request'
import { CsrfFailures, type CsrfFailure } from '../types/csrf'
import { CsrfFetchMetadata } from './CsrfFetchMetadata'
import { CsrfOrigin } from './CsrfOrigin'
import type { CsrfPolicy, ResolvedCsrfSettings } from './CsrfSettings'
import { CsrfTokens } from './CsrfTokens'

/** Tipos de corpo de onde o token pode vir (formulários e JSON; nunca multipart nem query string). */
const FORM = /^application\/x-www-form-urlencoded\b/i
const JSON_TYPE = /^application\/(?:[\w.+-]+\+)?json\b/i

/** Headers já lidos uma vez da requisição. */
type Headers = Readonly<Record<string, string>>

/** Valor enviado: ausente, malformado/corpo não lido ou o token. */
type Submitted = { readonly value: string } | CsrfFailure | undefined

/**
 * Portão CSRF de uma requisição insegura, na ordem: Fetch Metadata,
 * `Origin`/`Referer`, token armazenado (cookie/sessão) e, por último, o token
 * enviado (header ou campo do corpo). O corpo só é lido se tudo antes passou.
 *
 * @internal
 */
export class CsrfGuard {
  static async verify(request: AnyAsterRequest, settings: ResolvedCsrfSettings, policy: CsrfPolicy): Promise<CsrfFailure | undefined> {
    const headers = request.getHeaders()
    if (policy.fetchMetadata) {
      const rejected = CsrfFetchMetadata.check(headers, policy.trusted)
      if (rejected) return rejected
    }
    if (policy.originCheck !== false) {
      const rejected = CsrfOrigin.check(headers, policy.originCheck, policy.trusted, settings.selfOrigins)
      if (rejected) return rejected
    }

    if (settings.mode === 'synchronizer') {
      const session = settings.session(request)
      if (!session) return CsrfFailures.SESSION_MISSING
      const stored = session.get(settings.sessionKey)
      // Sem token guardado não há o que comparar: nem lê o corpo.
      if (typeof stored !== 'string' || stored === '') return CsrfFailures.TOKEN_MISSING
      const submitted = await CsrfGuard.submitted(request, headers, settings, policy)
      if (!submitted || !('value' in submitted)) return submitted ?? CsrfFailures.TOKEN_MISSING
      return CsrfTokens.matches(stored, submitted.value, settings.mask) ? undefined : CsrfFailures.TOKEN_INVALID
    }

    const cookie = CsrfGuard.cookie(headers, settings)
    if (cookie === undefined) return CsrfFailures.TOKEN_MISSING
    // Assinatura + vínculo de sessão antes de qualquer I/O: cookie forjado nem lê o corpo.
    if (!CsrfTokens.verify(settings.signer, settings.cookieName, settings.sessionId(request), cookie)) return CsrfFailures.TOKEN_INVALID
    const submitted = await CsrfGuard.submitted(request, headers, settings, policy)
    if (!submitted || !('value' in submitted)) return submitted ?? CsrfFailures.TOKEN_MISSING
    return CsrfTokens.matches(cookie, submitted.value, settings.mask) ? undefined : CsrfFailures.TOKEN_INVALID
  }

  /** Valor do cookie do token, se presente. */
  static cookie(headers: Headers, settings: ResolvedCsrfSettings): string | undefined {
    const value = CookieParser.parse(headers.cookie)[settings.cookieName]
    return value === '' ? undefined : value
  }

  /**
   * Token enviado: header primeiro; senão o campo do corpo (só urlencoded/JSON).
   * O corpo vem do `getBody()` memoizado do core (o handler recebe o mesmo
   * valor, sem reler), lido sob `maxBodyBytes`: o menor entre o limite do app
   * e o da config, aplicado só a esta leitura. Corpo acima do limite (inclusive
   * chunked) ou já entregue em streaming não é inspecionado.
   */
  static async submitted(request: AnyAsterRequest, headers: Headers, settings: ResolvedCsrfSettings, policy: CsrfPolicy): Promise<Submitted> {
    const header = headers[policy.header]
    if (header) return CsrfGuard.#shape(header)
    if (policy.bodyField === false) return undefined

    const type = headers['content-type'] ?? ''
    const form = FORM.test(type)
    if (!form && !JSON_TYPE.test(type)) return undefined
    if (request.bodyState === 'streamed') return CsrfFailures.BODY_NOT_INSPECTED

    let body: unknown
    try {
      body = await CsrfGuard.#read(request, settings.maxBodyBytes)
    } catch (err) {
      return BodyTooLargeError.is(err) ? CsrfFailures.BODY_NOT_INSPECTED : undefined
    }

    if (typeof body === 'string' && form) body = Object.fromEntries(new URLSearchParams(body))
    if (typeof body !== 'object' || body === null) return undefined
    const value: unknown = Reflect.get(body, policy.bodyField)
    return typeof value === 'string' && value !== '' ? CsrfGuard.#shape(value) : undefined
  }

  /**
   * `getBody()` com o limite da config apenas durante a chamada: os adapters
   * leem `request.maxBodyBytes` de forma síncrona ao iniciar a leitura, então
   * o limite do app para o resto da requisição continua o mesmo.
   *
   * Invariante: o `BodyTooLargeError` obtido sob este limite menor fica
   * memoizado no `getBody()` (o corpo não pode ser relido nesta requisição).
   * É aceitável porque esse erro sempre vira BODY_NOT_INSPECTED (403) antes
   * do handler rodar. Workaround até o core expor um limite por chamada
   * (`getBody({ maxBytes })`); a premissa de leitura síncrona é coberta por
   * um teste com os quatro adapters (Node, Bun, Express, Fastify).
   */
  static #read(request: AnyAsterRequest, limit: number): Promise<unknown> | unknown {
    const previous = request.maxBodyBytes
    request.maxBodyBytes = previous === undefined ? limit : Math.min(previous, limit)
    try {
      return request.getBody()
    } finally {
      request.maxBodyBytes = previous
    }
  }

  /** Resposta de erro padronizada (`errorBody`). */
  static reject(response: AsterResponse, failure: CsrfFailure): AsterResponse {
    const body = errorBody(failure.status, failure.code, failure.message)
    return failure.status === 500 ? response.internalServerError(body) : response.forbidden(body)
  }

  static #shape(value: string): Submitted {
    return CsrfTokens.wellFormed(value) ? { value } : CsrfFailures.TOKEN_MALFORMED
  }
}
