import { AsterRequest } from '@asterflow/request'
import { AsterResponse, HttpErrorBody } from '@asterflow/response'
import { SchemaValidator } from '@asterflow/router'
import type { CookieIssue } from '../types/cookie'
import type { CookieHookArgs, CookieRouteEntry, CookieSetupArgs } from '../types/cookieRuntime'
import { CookieError } from './CookieError'
import { CookieSigner } from './CookieSigner'
import { CookieState } from './CookieState'
import { CookieStore } from './CookieStore'

/**
 * Glue between the cookie plugin and the core (internal, not exported by the package).
 *
 * - `register` (beforeInitialize): binds the app state, warns about weak secrets and
 *   fails `listen()` when a route declares signed cookies without `secrets`.
 * - `handle` (onRequest): unsigns the signed cookies of the route and validates them with its schema.
 */
export class CookieRuntime {
  /**
   * Binds the cookie state to the compiled classes of this app (mixins are applied before
   * `beforeInitialize`). Invalid secrets fail `listen()`, not the first request.
   * `bind`: another plugin (e.g. session) may already have resolved the state via `CookieState.for(app)`.
   *
   * @throws {CookieError} `SECRET_MISSING` when a route declares signed cookies and the plugin has no `secrets`.
   */
  static register({ instance, context, logger }: CookieSetupArgs): void {
    const state = CookieStore.bind(context, instance.classes.get(AsterRequest).prototype, instance.classes.get(AsterResponse).prototype)
    if (state.signer?.hasWeakSecret) {
      logger.warn('allowWeakSecrets accepted a short cookie secret: never use it in production', { 'Minimum Bytes': CookieSigner.MIN_SECRET_BYTES })
    }
    /* A route with signed cookies in an app without `secrets` is a configuration error: fail `listen()`. */
    const misconfigured = state.signer ? undefined : instance.routes().find(CookieRuntime.#hasSignedCookies)
    if (misconfigured) {
      throw new CookieError(`Route "${misconfigured.path}" declares signed cookies but the cookie plugin has no \`secrets\``, 'SECRET_MISSING')
    }
  }

  /**
   * Validates the cookies of the matched route: signed cookies are unsigned first
   * (an invalid signature drops the cookie), then the route schema runs.
   *
   * @returns A 500 when signed cookies are declared without secrets, a 422 when
   * validation fails, otherwise `undefined` (the request goes on).
   */
  static handle({ request, response, router, logger }: CookieHookArgs): AsterResponse | undefined {
    // No matched route or no `.cookies(...)`: nothing to validate and the parsing stays lazy.
    const spec = router?.definition.extensions.cookies
    if (!spec) return

    let input: Readonly<Record<string, string>> = request.cookies
    if (spec.signed.length > 0) {
      // One signer lookup per request: the guard below and each `unsign` use the same one.
      const signer = CookieState.of(request)?.signer
      // Extra defense: a route registered after `listen()` escapes the `beforeInitialize` check.
      if (!signer) {
        logger.error('Route declares signed cookies but the cookie plugin has no `secrets`', undefined, { Signed: spec.signed.join(', ') })
        return response.internalServerError(HttpErrorBody.create(500, 'COOKIE_SECRET_MISSING', 'Cookie secrets are not configured'))
      }
      // Prototype-less like the parsed jar: a `__proto__` cookie stays an ordinary key.
      const verified: Record<string, string> = Object.assign(Object.create(null), input)
      for (const name of spec.signed) {
        if (verified[name] === undefined) continue
        // Cached per request: the handler reads `unsignCookie`/`isCookieRotated(name)` without redoing the HMAC.
        const result = CookieStore.unsign(request, name, signer)
        if (result) {
          verified[name] = result.value
        } else {
          // Invalid/expired signature: the cookie disappears before validation (never log the value).
          delete verified[name]
          logger.debug('Discarded cookie with invalid signature', { Cookie: name })
        }
      }
      input = verified
    }

    const parsed = SchemaValidator.validate(spec.schema, input)
    if (!parsed.success) {
      // Path and code only: a custom message may repeat the value, often a session token (OWASP Logging Cheat Sheet).
      const issues: CookieIssue[] = parsed.issues.map(({ path, code }) => ({ path, code }))
      return response.validationError(HttpErrorBody.create(422, 'COOKIE_VALIDATION_FAILED', 'Invalid cookies', { issues }))
    }
    // Only the typed view changes (getCookie/getSignedCookie read the raw header).
    request.extend({ cookies: parsed.data })
  }

  /** Whether a route declares at least one signed cookie. */
  static #hasSignedCookies(entry: CookieRouteEntry): boolean {
    return (entry.definition.extensions.cookies?.signed.length ?? 0) > 0
  }
}
