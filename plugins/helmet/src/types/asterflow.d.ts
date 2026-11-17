import type { BaseContext, BodyMap, Responders } from '@asterflow/response'
import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { HelmetRouteOptions } from './helmet'

/** `.helmet(options)` no builder: sobrescreve a config do app na rota, ou `false` desliga os cabeçalhos nela. */
declare module '@asterflow/router' {
  interface RouteExtensions {
    helmet?: HelmetRouteOptions
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    helmet(options: HelmetRouteOptions): MethodClass<Props>
  }
}

declare module '@asterflow/response' {
  // Declaration merging exige os mesmos parâmetros de tipo da classe, mesmo sem uso aqui.
  /* eslint-disable @typescript-eslint/no-unused-vars */
  interface AsterResponse<
    RawResponder extends Responders = Responders,
    BodySchema extends BodyMap<RawResponder> = BodyMap<RawResponder>,
    StatusCode extends keyof BodySchema = keyof BodySchema,
    Context extends BaseContext = BaseContext
  > {
    /**
     * Nonce da CSP desta resposta (128 bits, base64), gerado na primeira leitura.
     * Opcional porque só existe nas respostas de apps com o `helmetPlugin`.
     */
    readonly cspNonce?: string
  }
  /* eslint-enable @typescript-eslint/no-unused-vars */
}
