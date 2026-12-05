import type { AnyAsterRequest, PluginLogger } from '@asterflow/plugin'
import type { AsterResponse } from '@asterflow/response'
import type { RouteEntry } from '@asterflow/router'
import type { AnyAsterflow } from 'asterflow'
import type { CorsHeaders, CorsOptions } from '../types/cors'
import type { CorsHookArgs } from '../types/corsRuntime'
import { CorsPolicy } from './CorsPolicy'

/**
 * Glue between the plugin and the core (internal, not exported by the package).
 *
 * - `register` (beforeInitialize): validates the global and per-route policies and logs warnings.
 * - `handle` (onRequest): computes the request headers (kept per
 *   request) and answers the preflight before the lookup/404.
 * - `finalize` (`onSend` with `{ final: true }`): the only place that writes the
 *   headers, on the response actually sent (core 200/404/422/500,
 *   short-circuit of another plugin, 500 that replaces an `onSend` that threw,
 *   adapter 500); recomputes if the plugin `onRequest` did not run.
 *
 * Each instance keeps the state of one app with the plugin (keyed by the app instance).
 */
export class CorsRuntime {
  static readonly #apps = new WeakMap<object, CorsRuntime>()
  /** Headers already computed per request; `null` = CORS off on the route. */
  static readonly #resolved = new WeakMap<object, CorsHeaders | null>()
  /** Refuses everything: used when the `.cors()` of a route registered after `listen()` is invalid. */
  static readonly #DENY = new CorsPolicy({ ...CorsPolicy.DEFAULTS, origin: () => false })

  /** Warnings already logged (once per app, even when coming from different policies). */
  readonly #warned = new Set<string>()
  /** Policies whose warnings were already seen. */
  readonly #checked = new WeakSet<CorsPolicy>()
  /** Invalid route overrides already reported. */
  readonly #failed = new WeakSet<object>()

  private constructor(readonly options: CorsOptions, readonly logger: PluginLogger) {}

  static register(instance: AnyAsterflow, options: CorsOptions, logger: PluginLogger): void {
    // Throws (and fails `listen()`) if the global config or the `.cors()` of some route is invalid.
    const policies: (CorsPolicy | null)[] = [CorsPolicy.for(options)]
    for (const entry of instance.routes.list()) policies.push(CorsPolicy.for(options, entry.definition.extensions.cors))
    const state = new CorsRuntime(options, logger)
    CorsRuntime.#apps.set(instance, state)
    for (const policy of policies) state.#warn(policy)
  }

  /** `onRequest`: synchronous unless the origin matcher is async (no Promise per request otherwise). */
  static handle({ instance, request, response, router }: CorsHookArgs): AsterResponse | undefined | Promise<AsterResponse | undefined> {
    const state = CorsRuntime.#apps.get(instance)
    if (!state) return
    const info = CorsPolicy.inspect(request)
    // The preflight uses the policy of the route the browser is going to call (`Access-Control-Request-Method`).
    const entry = info.preflight ? instance.routes.find(info.routeMethod, request.url.getPathname()) : router
    const policy = state.#policyFor(entry)
    if (!policy) {
      CorsRuntime.#resolved.set(request, null)
      return
    }
    const headers = policy.headers(info, state.logger)
    return headers instanceof Promise
      ? headers.then((value) => CorsRuntime.#settle(policy, info.preflight, request, response, value))
      : CorsRuntime.#settle(policy, info.preflight, request, response, headers)
  }

  /** Keeps the computed headers and answers the preflight when the plugin owns it. */
  static #settle(policy: CorsPolicy, preflight: boolean, request: AnyAsterRequest, response: AsterResponse, headers: CorsHeaders): AsterResponse | undefined {
    CorsRuntime.#resolved.set(request, headers)
    if (preflight && !policy.preflightContinue) {
      return policy.optionsSuccessStatus === 200 ? response.status(200).send('') : response.noContent(null)
    }
    return undefined
  }

  /** Writes the request headers on the final response; recomputes if the plugin `onRequest` did not run. */
  static finalize({ instance, request, response }: CorsHookArgs): AsterResponse | Promise<AsterResponse> {
    const headers = CorsRuntime.#resolved.has(request)
      ? CorsRuntime.#resolved.get(request)
      : CorsRuntime.#recompute(instance, request)
    if (headers instanceof Promise) return headers.then((value) => CorsRuntime.#write(response, value))
    return CorsRuntime.#write(response, headers)
  }

  static #write(response: AsterResponse, headers: CorsHeaders | null | undefined): AsterResponse {
    if (headers) CorsPolicy.applyTo(response, headers)
    return response
  }

  static #recompute(instance: AnyAsterflow, request: AnyAsterRequest): CorsHeaders | null | Promise<CorsHeaders> {
    const state = CorsRuntime.#apps.get(instance)
    if (!state) return null
    const info = CorsPolicy.inspect(request)
    const policy = state.#policyFor(instance.routes.find(info.routeMethod, request.url.getPathname()))
    return policy && policy.headers(info, state.logger)
  }

  /** Policy of the route; an invalid `.cors()` (route registered after `listen()`) is logged once and refuses everything. */
  #policyFor(entry: RouteEntry | undefined): CorsPolicy | null {
    const route = entry?.definition.extensions.cors
    try {
      const policy = CorsPolicy.for(this.options, route)
      this.#warn(policy)
      return policy
    } catch (error) {
      const key = route || this.options
      if (!this.#failed.has(key)) {
        this.#failed.add(key)
        this.logger.error('CORS: invalid route options; cross-origin access is denied on this route', error, { Path: entry?.path })
      }
      return CorsRuntime.#DENY
    }
  }

  #warn(policy: CorsPolicy | null): void {
    if (!policy || this.#checked.has(policy)) return
    this.#checked.add(policy)
    for (const warning of policy.warnings) {
      if (this.#warned.has(warning)) continue
      this.#warned.add(warning)
      this.logger.warn(`CORS: ${warning}`)
    }
  }
}
