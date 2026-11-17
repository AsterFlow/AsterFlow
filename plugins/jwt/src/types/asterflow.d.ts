import type { DefaultMethodProps, MergeProps, MethodProps } from '@asterflow/router'
import type { InferJWTRequestFragment } from './inferRequest'
import type { JWTRegisteredPayload, JWTRouteOptions } from './jwt'

/** Fallback ambiente para rotas sem `.jwt()` (middleware, verificação manual): opcional, mas tipado pelo registro. */
declare module '@asterflow/request' {
  interface AsterRequest {
    /** Payload verificado. Só definido em rotas com `.jwt()`. */
    jwt?: JWTRegisteredPayload
  }
}

/**
 * `.jwt(options)` no builder (some após `.handler(...)`, como os demais elos).
 * Sobrecargas pelo argumento: `optional: true` dá `P | undefined`, ausente ou
 * `false` dá `P`, e um `boolean` não literal cai no caso seguro `P | undefined`.
 * Assim `.jwt<Claims>({ optional: true })` funciona sem um segundo genérico.
 */
declare module '@asterflow/router' {
  interface RouteExtensions {
    jwt?: JWTRouteOptions<object>
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    jwt<P extends object = JWTRegisteredPayload>(
      options: JWTRouteOptions<P> & { optional: true }
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferJWTRequestFragment<P, { optional: true }> }>>
    jwt<P extends object = JWTRegisteredPayload>(
      options?: JWTRouteOptions<P> & { optional?: false }
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferJWTRequestFragment<P, { optional: false }> }>>
    jwt<P extends object = JWTRegisteredPayload>(
      options: JWTRouteOptions<P>
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferJWTRequestFragment<P, { optional: true }> }>>
  }
}
