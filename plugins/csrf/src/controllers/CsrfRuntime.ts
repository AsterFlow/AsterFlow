import { AsterRequest } from '@asterflow/request'
import { AsterResponse } from '@asterflow/response'
import type { CsrfRouteOptions } from '../types/csrf'
import type { CsrfHookArgs, CsrfSetupArgs } from '../types/csrfRuntime'
import type { ResolvedCsrfSettings } from '../types/csrfSettings'
import { CsrfGuard } from './CsrfGuard'
import { CsrfSession } from './CsrfSession'
import { CsrfSettings } from './CsrfSettings'
import { CsrfStore } from './CsrfStore'

/**
 * Glue between the CSRF plugin and the core (internal, not exported by the package).
 *
 * - `register` (beforeInitialize): resolves the settings and binds them to the app classes.
 * - `handle` (onRequest): verifies the request and rejects it when the check fails.
 */
export class CsrfRuntime {
  /**
   * Resolves and installs the settings of this app.
   * An invalid config (no `secrets`, invalid cookie name...) throws and fails `listen()`.
   */
  static register({ instance, context, logger }: CsrfSetupArgs): void {
    const requests = instance.classes.get(AsterRequest).prototype
    const settings = CsrfSettings.resolve(context, CsrfSession.isInstalled(requests))
    for (const warning of settings.warnings) logger.warn(warning)
    CsrfStore.install(settings, logger, requests, instance.classes.get(AsterResponse).prototype)
  }

  /**
   * Verifies the CSRF protection of the matched route.
   *
   * @returns The rejection response when the check fails, otherwise `undefined`.
   */
  static handle({ request, response, router, logger }: CsrfHookArgs): Promise<AsterResponse | undefined> | undefined {
    const settings = CsrfStore.state(request)
    if (!settings) return
    // `csrfToken()` needs the response to schedule the `Set-Cookie`.
    request.locals.csrfResponse = response

    // No matched route: the core 404 goes on untouched.
    const options = router?.definition.extensions.csrf
    if (!router || options === false || settings.ignoredMethods.has(request.getMethod())) return

    // Only an unsafe matched request pays for a promise; the rest return synchronously.
    return CsrfRuntime.#check({ request, response, logger }, settings, options)
  }

  static async #check({ request, response, logger }: Omit<CsrfHookArgs, 'router'>, settings: ResolvedCsrfSettings, options: CsrfRouteOptions | undefined): Promise<AsterResponse | undefined> {
    const failure = await CsrfGuard.verify(request, settings, CsrfSettings.route(settings, options))
    if (!failure) return undefined
    // Never log token values.
    if (failure.status === 500) logger.error('CSRF synchronizer mode has no session on the request', undefined, { Path: request.getPathname() })
    else logger.debug('CSRF check failed', { Code: failure.code, Method: request.getMethod(), Path: request.getPathname() })
    return CsrfGuard.reject(response, failure)
  }
}
