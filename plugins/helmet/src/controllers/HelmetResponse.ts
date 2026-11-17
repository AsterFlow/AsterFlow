import type { ServerResponse } from 'node:http'
import { CallbackInfo, Mixin } from '@asterflow/plugin'
import { AsterResponse, ResponseStream, type OutgoingResponse } from '@asterflow/response'
import { HelmetRuntime } from './HelmetRuntime'

/**
 * Grava os cabeçalhos no único ponto de saída de toda resposta, o `serialize()`
 * protegido (usado por `toResponse`, `toServerResponse` e `getOutgoing`). Assim
 * 200, 404, 422, 500, curtos-circuitos de outros plugins e o 500 do adapter
 * recebem os cabeçalhos, qualquer que seja a ordem dos plugins. Cada chamada
 * cria um `Headers` novo, então `apply()` roda de novo (só cópia de strings).
 */
@Mixin.target(AsterResponse, { name: 'HelmetResponse' })
export class HelmetResponse extends Mixin.of(AsterResponse) {
  /**
   * Nonce da CSP desta resposta; só entra no cabeçalho depois de lido.
   * `undefined` quando a política da resposta não tem CSP com `NONCE`
   * (`contentSecurityPolicy: false`, `.helmet(false)` ou sem o marcador).
   */
  get cspNonce(): string | undefined {
    return HelmetRuntime.policyOf(this)?.csp?.usesNonce ? HelmetRuntime.nonceOf(this) : undefined
  }

  @Mixin.around('serialize')
  helmetSerialize(proceed: () => OutgoingResponse): OutgoingResponse {
    const serialized = proceed()
    const policy = HelmetRuntime.policyOf(this)
    if (!policy) return serialized
    // Um corpo em streaming é lido depois dos cabeçalhos: um `cspNonce` lido só dentro
    // do stream ficaria fora do cabeçalho, então o nonce é gerado já aqui.
    const eager = policy.csp?.usesNonce === true && ResponseStream.isStream(serialized.body)
    policy.apply(serialized.headers, eager ? HelmetRuntime.nonceOf(this) : HelmetRuntime.peekNonce(this))
    return serialized
  }

  /**
   * O Express grava `X-Powered-By` com `res.setHeader` antes do handler, e o
   * `writeHead` do Node mescla esses cabeçalhos: remove-o do `ServerResponse` cru.
   */
  @Mixin.inject('toServerResponse', 'before')
  helmetRemovePoweredBy(info: CallbackInfo<[ServerResponse]>): void {
    if (HelmetRuntime.policyOf(this)?.removePoweredBy) info.args[0].removeHeader?.('x-powered-by')
  }
}
