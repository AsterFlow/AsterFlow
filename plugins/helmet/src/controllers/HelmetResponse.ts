import type { ServerResponse } from 'node:http'
import { CallbackInfo, Mixin } from '@asterflow/plugin'
import { AsterResponse, ResponseStream, type DefaultHeader, type OutgoingBody } from '@asterflow/response'
import { HelmetRuntime } from './HelmetRuntime'

/**
 * Supplies the headers through the protected `defaultHeaders()` hook, used by the
 * single exit point of every response (`serialize()`, behind `toResponse`,
 * `toServerResponse` and `getOutgoing`). So 200, 404, 422, 500, short-circuits
 * from other plugins and the adapter's 500 all get the headers, whatever the
 * plugin order. The pairs are precomputed by the policy: per request this only
 * returns a cached array (or, with a CSP nonce, joins the CSP template).
 */
@Mixin.target(AsterResponse, { name: 'HelmetResponse' })
export class HelmetResponse extends Mixin.of(AsterResponse) {
  /**
   * CSP nonce of this response; only added to the header after it is read.
   * `undefined` when the response policy has no CSP with `NONCE`
   * (`contentSecurityPolicy: false`, `.helmet(false)` or no marker).
   */
  get cspNonce(): string | undefined {
    return HelmetRuntime.policyOf(this)?.usesNonce ? HelmetRuntime.nonceOf(this) : undefined
  }

  @Mixin.around('defaultHeaders')
  helmetDefaultHeaders(proceed: (body: OutgoingBody) => readonly DefaultHeader[], body: OutgoingBody): readonly DefaultHeader[] {
    const policy = HelmetRuntime.policyOf(this)
    if (!policy) return proceed(body)
    const own = proceed(body)
    // Without a nonce in the CSP the nonce store is never touched.
    if (!policy.usesNonce) return own.length === 0 ? policy.defaultsFor() : [...own, ...policy.defaultsFor()]
    // A streaming body is read after the headers: a `cspNonce` read only inside
    // the stream would miss the header, so the nonce is generated right here.
    const nonce = ResponseStream.isStream(body) ? HelmetRuntime.nonceOf(this) : HelmetRuntime.peekNonce(this)
    const pairs = policy.defaultsFor(nonce)
    return own.length === 0 ? pairs : [...own, ...pairs]
  }

  /**
   * Express sets `X-Powered-By` with `res.setHeader` before the handler, and
   * Node's `writeHead` merges those headers: remove it from the raw `ServerResponse`.
   */
  @Mixin.inject('toServerResponse', 'before')
  helmetRemovePoweredBy(info: CallbackInfo<[ServerResponse]>): void {
    if (HelmetRuntime.policyOf(this)?.removePoweredBy) info.args[0].removeHeader?.('x-powered-by')
  }
}
