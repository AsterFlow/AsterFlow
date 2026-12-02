import type { DefaultMethodProps, MergeProps, MethodProps } from '@asterflow/router'
import type { AuthAmbientUser, AuthInfo, AuthRouteOptions, AuthUser } from './auth'
import type { InferAuthRequestFragment } from './inferRequest'

/** Ambient fallback for routes without `.auth()` (middleware, manual verification). */
declare module '@asterflow/request' {
  interface AsterRequest {
    /** Authenticated user. Only set on routes with `.auth()` or `AuthMiddleware`. */
    user?: AuthAmbientUser
    /** Strategy, roles and scopes of the authentication. */
    auth?: AuthInfo
  }
}

/**
 * `.auth(options)` on the builder (gone after `.handler(...)`). `optional: true`
 * gives `User | undefined`; absent or `false` gives `User`; a non-literal `boolean`
 * falls into the safe `User | undefined` case.
 */
declare module '@asterflow/router' {
  interface RouteExtensions {
    /** `.auth()` options registered on the route. */
    auth?: AuthRouteOptions<never>
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    /** Optional authentication (`optional: true`): `request.user` is `User | undefined`. */
    auth<User = AuthUser>(
      options: AuthRouteOptions<User> & { optional: true }
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferAuthRequestFragment<User, { optional: true }> }>>
    /** Required authentication (`optional` absent or `false`): `request.user` is `User`. */
    auth<User = AuthUser>(
      options?: AuthRouteOptions<User> & { optional?: false }
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferAuthRequestFragment<User, { optional: false }> }>>
    /** `optional` as a non-literal `boolean`: falls into the safe `User | undefined` case. */
    auth<User = AuthUser>(
      options: AuthRouteOptions<User>
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferAuthRequestFragment<User, { optional: true }> }>>
  }
}
