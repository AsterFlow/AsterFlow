import type { BaseContext, BodyMap, Responders } from '@asterflow/response'
import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { HelmetRouteOptions } from './helmet'

/** `.helmet(options)` on the builder: overrides the app config on the route, or `false` turns the headers off there. */
declare module '@asterflow/router' {
  /** `helmet` option stored on the route. */
  interface RouteExtensions {
    /** Helmet override on this route (`false` turns it off). */
    helmet?: HelmetRouteOptions
  }

  /** Route builder with the `.helmet()` method. */
  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    /** Overrides the app helmet config on this route. */
    helmet(options: HelmetRouteOptions): MethodClass<Props>
  }
}

/** Augmentation of `@asterflow/response`: exposes `cspNonce` on the responses. */
declare module '@asterflow/response' {
  /* eslint-disable @typescript-eslint/no-unused-vars */
  /**
   * Augmentation of `AsterResponse` with the CSP nonce. Declaration merging requires the
   * same type parameters as the class, even if unused here.
   */
  interface AsterResponse<
    RawResponder extends Responders = Responders,
    BodySchema extends BodyMap<RawResponder> = BodyMap<RawResponder>,
    StatusCode extends keyof BodySchema = keyof BodySchema,
    Context extends BaseContext = BaseContext
  > {
    /**
     * CSP nonce of this response (128 bits, base64), generated on first read.
     * Optional because it only exists on responses of apps with the `helmetPlugin`.
     */
    readonly cspNonce?: string
  }
  /* eslint-enable @typescript-eslint/no-unused-vars */
}
