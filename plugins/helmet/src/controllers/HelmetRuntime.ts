import { randomBytes } from 'node:crypto'
import type { PluginLogger } from '@asterflow/plugin'
import { AsterResponse } from '@asterflow/response'
import type { AnyAsterflow } from 'asterflow'
import * as pkg from '../../package.json'
import type { HelmetOptions, HelmetRouteOptions } from '../types/helmet'
import type { HelmetAppState, HelmetHookArgs, StatefulResponse } from '../types/helmetRuntime'
import { HelmetPolicy } from './HelmetPolicy'
import { HelmetState } from './HelmetState'

const STATE: typeof HelmetState.KEY = HelmetState.KEY

/**
 * Glue between the plugin and the core (internal, not exported by the package).
 *
 * - `register` (beforeInitialize): validates the app and route policies
 *   (fails `listen()`), logs warnings and binds the state to the app `AsterResponse`.
 * - `handle` (onRequest): binds the route `.helmet()` override to the response.
 * - `policyOf`/`peekNonce` (`serialize` mixin): what to write on the response.
 */
export class HelmetRuntime {
  /**
   * Values the plugin puts in the context via `decorate` (single source: the
   * `index.ts` decorates from here). They are not options, so `register` removes them.
   */
  static readonly DECORATIONS = Object.freeze({ creator: 'Ashu11-A', version: pkg.version })

  /** Route policy per response; `null` = `.helmet(false)`. */
  static readonly #routes = new WeakMap<object, HelmetPolicy | null>()
  static readonly #nonces = new WeakMap<object, string>()

  static register(instance: AnyAsterflow, context: object, logger: PluginLogger): void {
    const options: HelmetOptions = Object.fromEntries(Object.entries(context).filter(([key]) => !Object.hasOwn(HelmetRuntime.DECORATIONS, key)))
    // Throws (and fails `listen()`) if the app config or the `.helmet()` of some route is invalid.
    const policy = HelmetPolicy.for(options)
    const state: HelmetAppState = { options, policy, logger, warned: new Set(), invalid: new Set() }
    HelmetRuntime.#warn(state, policy)
    // Compiles (and caches in `HelmetPolicy.for`) the known routes: per request it is a `WeakMap.get`.
    for (const entry of instance.routes.list()) HelmetRuntime.#warn(state, HelmetPolicy.for(options, entry.definition.extensions.helmet))
    // The mixins are compiled before `beforeInitialize`: this is the prototype of the app responses.
    Object.defineProperty(instance.classes.get(AsterResponse).prototype, STATE, { value: state, configurable: true })
  }

  static handle({ router, response }: Pick<HelmetHookArgs, 'router' | 'response'>): void {
    if (!router) return
    const route = router.definition.extensions.helmet
    if (route === undefined) return
    const state = HelmetRuntime.#stateOf(response)
    if (!state) return
    HelmetRuntime.#routes.set(response, HelmetRuntime.#policyFor(state, route, router.path))
  }

  /** Policy applied to `response`: the route one, otherwise the app one; `null` outside an app with the plugin or with `.helmet(false)`. */
  static policyOf(response: object): HelmetPolicy | null {
    const state = HelmetRuntime.#stateOf(response)
    if (!state) return null
    const route = HelmetRuntime.#routes.get(response)
    return route === undefined ? state.policy : route
  }

  /** Nonce of the response, generated (128 bits, CSPRNG) on first read. */
  static nonceOf(response: object): string {
    let nonce = HelmetRuntime.#nonces.get(response)
    if (nonce === undefined) {
      nonce = randomBytes(16).toString('base64')
      HelmetRuntime.#nonces.set(response, nonce)
    }
    return nonce
  }

  /** Nonce already generated, without creating one. */
  static peekNonce(response: object): string | undefined {
    return HelmetRuntime.#nonces.get(response)
  }

  static #stateOf(target: object): HelmetAppState | undefined {
    return (target as StatefulResponse)[STATE]
  }

  /**
   * Route override, cached in `HelmetPolicy.for` (per options object). A
   * route registered after `listen()` with invalid options logs once and uses the
   * app policy (the headers keep going out).
   */
  static #policyFor(state: HelmetAppState, route: HelmetRouteOptions, path: string): HelmetPolicy | null {
    if (state.invalid.has(route)) return state.policy
    try {
      const policy = HelmetPolicy.for(state.options, route)
      HelmetRuntime.#warn(state, policy)
      return policy
    } catch (error) {
      state.invalid.add(route)
      state.logger.error('Helmet: invalid route options; the app policy is used on this route', error, { Path: path })
      return state.policy
    }
  }

  static #warn(state: HelmetAppState, policy: HelmetPolicy | null): void {
    for (const warning of policy?.warnings ?? []) {
      if (state.warned.has(warning)) continue
      state.warned.add(warning)
      state.logger.warn(`Helmet: ${warning}`)
    }
  }
}
