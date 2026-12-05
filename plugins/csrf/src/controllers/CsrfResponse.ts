import { Mixin } from '@asterflow/plugin'
import { AsterResponse, type OutgoingResponse } from '@asterflow/response'
import * as CsrfStore from './CsrfStore'

/** Appends the token's `Set-Cookie` by wrapping `serialize()` (independent of `cookiePlugin`). @internal */
@Mixin.target(AsterResponse, { name: 'CsrfResponse' })
export class CsrfResponse extends Mixin.of(AsterResponse) {
  @Mixin.around('serialize')
  appendCsrfCookie(proceed: () => OutgoingResponse): OutgoingResponse {
    const serialized = proceed()
    const line = CsrfStore.cookie(this)
    if (!line) return serialized
    // Does not duplicate a same-name cookie already set by the user/`cookiePlugin`
    // (two identical `Set-Cookie` leave the choice to the browser, RFC 6265 §5.3).
    const { settings, logger } = CsrfStore.requireRecord(this)
    const prefix = `${settings.cookieName}=`
    if (!serialized.headers.getSetCookie().some((entry) => entry.startsWith(prefix))) {
      serialized.headers.append('Set-Cookie', line)
      return serialized
    }
    // The token returned by `csrfToken()` would not match the cookie the browser
    // stores: the next POST fails with CSRF_TOKEN_INVALID. The name is reserved.
    logger.warn(`CSRF cookie "${settings.cookieName}" was already set by the response; the csrf token cookie was dropped (this name is reserved for the csrf plugin)`)
    return serialized
  }
}
