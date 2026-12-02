import type { DefaultMethodProps, MergeProps, MethodProps } from '@asterflow/router'
import type { InferJWTRequestFragment } from './inferRequest'
import type { JWTRegisteredPayload, JWTRouteOptions } from './jwt'

/** Ambient fallback for routes without `.jwt()` (middleware, manual verification): optional, but typed by the registry. */
declare module '@asterflow/request' {
  /** AsterFlow request with the verified JWT payload. */
  interface AsterRequest {
    /** Verified payload. Only set on routes with `.jwt()`. */
    jwt?: JWTRegisteredPayload
  }
}

/** Augmentations of `@asterflow/router`: the `jwt` route extension and the `.jwt()` builder link. */
declare module '@asterflow/router' {
  /** Extensions registered on the route. */
  interface RouteExtensions {
    /** `.jwt()` options registered on the route (read by the JWTGuard). */
    jwt?: JWTRouteOptions<object>
  }

  /** Method builder: gets the `.jwt()` link. */
  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    /**
     * `.jwt(options)` on the builder (gone after `.handler(...)`, like the other links).
     * Overloads by argument: `optional: true` gives `P | undefined`, absent or
     * `false` gives `P`, and a non-literal `boolean` falls into the safe `P | undefined` case.
     * That way `.jwt<Claims>({ optional: true })` works without a second generic.
     */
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
