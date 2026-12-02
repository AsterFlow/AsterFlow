import type { AsterResponse } from '@asterflow/response'
import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { CsrfRotateOptions, CsrfRouteOptions } from './csrf'
import type { CsrfIssuedToken } from './csrfStore'

/**
 * Members added by the mixin. In an app without the plugin, calling them throws
 * `CsrfError` with code `STATE_MISSING`.
 */
declare module '@asterflow/request' {
  interface RequestLocals {
    /** Response of the current request (stored in `onRequest`; `csrfToken()` schedules the `Set-Cookie` on it). */
    csrfResponse?: AsterResponse
    /** Double-submit token already issued in this request. */
    csrfToken?: CsrfIssuedToken
  }

  interface AsterRequest {
    /** CSRF token of the request (issues the cookie/stores it in the session if needed). */
    csrfToken(): Promise<string>
    /** Generates a new token, dropping the current one (call it after login, once the session has its new ID). */
    csrfRotate(options?: CsrfRotateOptions): Promise<string>
  }
}

/** `.csrf(false)` turns the protection off on the route; `.csrf({...})` overrides options. */
declare module '@asterflow/router' {
  interface RouteExtensions {
    /** `false` turns it off; an object overrides the route options. */
    csrf?: false | CsrfRouteOptions
  }

  /** Declaration merging requires the same type parameters as the class. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface MethodClass<Props extends MethodProps = DefaultMethodProps> {
    /** Turns off (`false`) or overrides the CSRF options of the route. */
    csrf(options: false | CsrfRouteOptions): this
  }
}
