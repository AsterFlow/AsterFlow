import type { BaseContext, BodyMap, Responders } from '@asterflow/response'
import type { AnySchema, DefaultMethodProps, InferSchema, MergeProps, MethodProps } from '@asterflow/router'
import type { CookieLocals, CookieOptions, CookieScope, UnsignResult } from './cookie'
import type { InferCookieRequestFragment } from './cookieExtension'

/**
 * Members added by the mixins, typed as present like those of the other plugins
 * (`request.session()`, `request.csrfToken()`). The types are global but the members
 * only exist in apps that registered the plugin: without it, calling one throws.
 */
declare module '@asterflow/request' {
  interface RequestLocals {
    /** `cookiePlugin` state per request (cache of the header and of the `unsign` results). */
    cookie?: CookieLocals
  }

  interface AsterRequest {
    /** Cookies from the `Cookie` header (lazy, cached); on a route with `.cookies(schema)`, the schema output. */
    cookies: Readonly<Record<string, string>>
    /** Raw header value, even on a route with `.cookies(schema)`. */
    getCookie(name: string): string | undefined
    /** Verified value of a signed cookie; `undefined` if absent, tampered with or expired. */
    getSignedCookie(name: string): string | undefined
    /** Full verification result (`rotated`, `expiresAt`), cached per request. */
    unsignCookie(name: string): UnsignResult | undefined
    /** `true` if the signed cookie validated with an old secret. */
    isCookieRotated(name: string): boolean
  }
}

declare module '@asterflow/response' {
  /* eslint-disable @typescript-eslint/no-unused-vars */
  /** Declaration merging requires the same type parameters as the class, even if unused here. */
  interface AsterResponse<
    RawResponder extends Responders = Responders,
    BodySchema extends BodyMap<RawResponder> = BodyMap<RawResponder>,
    StatusCode extends keyof BodySchema = keyof BodySchema,
    Context extends BaseContext = BaseContext
  > {
    /** Sets a cookie (`Set-Cookie`) merging the plugin default attributes. */
    cookie(name: string, value: string, options?: CookieOptions): this
    /** Sets a cookie signed with `secrets[0]` (HMAC-SHA256). */
    signedCookie(name: string, value: string, options?: CookieOptions): this
    /** Re-issues a verified cookie (e.g. rotated) keeping the original `expiresAt`. */
    resignCookie(name: string, result: UnsignResult, options?: Omit<CookieOptions, 'maxAge' | 'expires'>): this
    /** Expires the cookie in the browser (same Domain/Path used to set it). */
    clearCookie(name: string, options?: Omit<CookieOptions, 'maxAge' | 'expires'>): this
    /** Registers a ready `Set-Cookie` line in the name + Domain + Path scope (replaces the previous one of the same scope). */
    setCookieLine(name: string, line: string, scope?: CookieScope): this
    /** `Set-Cookie` lines set by the plugin on this response. */
    getSetCookies(): string[]
  }
  /* eslint-enable @typescript-eslint/no-unused-vars */
}

/** `.cookies(schema, { signed })` on the builder. */
declare module '@asterflow/router' {
  interface RouteExtensions {
    /** Schema and signed names declared by `.cookies(schema, { signed })`. */
    cookies?: { schema: AnySchema, signed: readonly string[] }
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    /** Validates the route cookies with `schema`; `signed` lists the cookies verified before validation. */
    cookies<const S extends AnySchema>(
      schema: S,
      options?: { signed?: readonly (keyof InferSchema<S> & string)[] }
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferCookieRequestFragment<S> }>>
  }
}
