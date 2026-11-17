import { Mixin } from '@asterflow/plugin'
import { AsterResponse, type OutgoingResponse } from '@asterflow/response'
import { CsrfStore } from './CsrfStore'

/** Anexa o `Set-Cookie` do token envolvendo o `serialize()` (independe de `cookiePlugin`). @internal */
@Mixin.target(AsterResponse, { name: 'CsrfResponse' })
export class CsrfResponse extends Mixin.of(AsterResponse) {
  @Mixin.around('serialize')
  appendCsrfCookie(proceed: () => OutgoingResponse): OutgoingResponse {
    const serialized = proceed()
    const line = CsrfStore.cookie(this)
    if (!line) return serialized
    // Não duplica um cookie de mesmo nome já posto pelo usuário/`cookiePlugin`
    // (dois `Set-Cookie` iguais deixam a escolha para o navegador, RFC 6265 §5.3).
    const { settings, logger } = CsrfStore.requireRecord(this)
    const prefix = `${settings.cookieName}=`
    if (!serialized.headers.getSetCookie().some((entry) => entry.startsWith(prefix))) {
      serialized.headers.append('Set-Cookie', line)
      return serialized
    }
    // O token devolvido por `csrfToken()` não casa com o cookie que o navegador
    // guardará: o próximo POST falha com CSRF_TOKEN_INVALID. O nome é reservado.
    logger.warn(`CSRF cookie "${settings.cookieName}" was already set by the response; the csrf token cookie was dropped (this name is reserved for the csrf plugin)`)
    return serialized
  }
}
