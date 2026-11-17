import type { DefaultMethodProps, MergeProps, MethodProps } from '@asterflow/router'
import type { AuthAmbientUser, AuthInfo, AuthRouteOptions, AuthUser } from './auth'
import type { InferAuthRequestFragment } from './inferRequest'

/** Fallback ambiente para rotas sem `.auth()` (middleware, verificação manual). */
declare module '@asterflow/request' {
  interface AsterRequest {
    /** Usuário autenticado. Só definido em rotas com `.auth()` ou `AuthMiddleware`. */
    user?: AuthAmbientUser
    /** Estratégia, papéis e escopos da autenticação. */
    auth?: AuthInfo
  }
}

/**
 * `.auth(options)` no builder (some após `.handler(...)`). `optional: true`
 * dá `User | undefined`; ausente ou `false` dá `User`; um `boolean` não literal
 * cai no caso seguro `User | undefined`.
 */
declare module '@asterflow/router' {
  interface RouteExtensions {
    auth?: AuthRouteOptions<never>
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    auth<User = AuthUser>(
      options: AuthRouteOptions<User> & { optional: true }
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferAuthRequestFragment<User, { optional: true }> }>>
    auth<User = AuthUser>(
      options?: AuthRouteOptions<User> & { optional?: false }
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferAuthRequestFragment<User, { optional: false }> }>>
    auth<User = AuthUser>(
      options: AuthRouteOptions<User>
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferAuthRequestFragment<User, { optional: true }> }>>
  }
}
