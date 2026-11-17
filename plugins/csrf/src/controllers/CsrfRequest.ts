import { CookieSerializer } from '@asterflow/cookie'
import { Mixin } from '@asterflow/plugin'
import { AsterRequest, type AnyAsterRequest } from '@asterflow/request'
import { CsrfError } from './CsrfError'
import { CsrfGuard } from './CsrfGuard'
import type { ResolvedCsrfSettings } from './CsrfSettings'
import { CsrfStore } from './CsrfStore'
import { CsrfTokens } from './CsrfTokens'

/**
 * `request.csrfToken()` / `request.csrfRotate()`.
 *
 * - double-submit: reaproveita o cookie válido da sessão atual (várias abas
 *   continuam funcionando); senão assina um novo e agenda o `Set-Cookie`.
 *   Um cookie assinado por segredo antigo é reemitido com o primário.
 * - synchronizer: reaproveita o token da sessão ou grava um novo.
 *
 * `csrfToken()` é idempotente por requisição (com `mask`, o valor subjacente
 * é o mesmo, mas cada chamada devolve uma máscara diferente); `csrfRotate()` sempre gera um
 * novo (chame após login/troca de privilégio, OWASP). Os auxiliares ficam no
 * `CsrfStore` (mixins só copiam membros de instância).
 *
 * @internal
 */
@Mixin.target(AsterRequest, { name: 'CsrfRequest' })
export class CsrfRequest extends Mixin.of(AsterRequest) {
  csrfToken(): string {
    const settings = CsrfStore.require(this)
    const token = CsrfRequest.#raw(this, settings)
    return settings.mask ? CsrfTokens.mask(token) : token
  }

  /** Descarta o token atual e emite outro (cookie novo ou valor novo na sessão). */
  csrfRotate(): string {
    const settings = CsrfStore.require(this)
    const token = CsrfRequest.#rotate(this, settings)
    return settings.mask ? CsrfTokens.mask(token) : token
  }

  static #raw(request: AnyAsterRequest, settings: ResolvedCsrfSettings): string {
    const cached = request.locals.csrfToken
    if (cached !== undefined) return cached

    if (settings.mode === 'synchronizer') {
      const stored = CsrfRequest.#session(request, settings).get(settings.sessionKey)
      return typeof stored === 'string' && stored !== '' ? CsrfRequest.#remember(request, stored) : CsrfRequest.#rotate(request, settings)
    }
    const current = CsrfGuard.cookie(request.getHeaders(), settings)
    const verified = current === undefined ? undefined : CsrfTokens.verify(settings.signer, settings.cookieName, settings.sessionId(request), current)
    return current !== undefined && verified && !verified.rotated ? CsrfRequest.#remember(request, current) : CsrfRequest.#rotate(request, settings)
  }

  static #rotate(request: AnyAsterRequest, settings: ResolvedCsrfSettings): string {
    if (settings.mode === 'synchronizer') {
      const token = CsrfTokens.generate(settings.tokenBytes)
      CsrfRequest.#session(request, settings).set(settings.sessionKey, token)
      return CsrfRequest.#remember(request, token)
    }
    const response = request.locals.csrfResponse
    if (!response) throw new CsrfError('csrfToken() needs the response of the current request', 'STATE_MISSING')
    const token = CsrfTokens.sign(settings.signer, settings.cookieName, settings.sessionId(request), settings.tokenBytes)
    CsrfStore.setCookie(response, CookieSerializer.serialize(settings.cookieName, token, settings.cookieOptions))
    return CsrfRequest.#remember(request, token)
  }

  static #session(request: AnyAsterRequest, settings: ResolvedCsrfSettings) {
    const session = settings.session(request)
    if (!session) throw new CsrfError('The synchronizer mode requires a session on the request', 'SESSION_MISSING')
    return session
  }

  static #remember(request: AnyAsterRequest, token: string): string {
    request.locals.csrfToken = token
    return token
  }
}
