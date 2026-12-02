import type { PluginLogger, RequestHookInput } from '@asterflow/plugin'
import type { HelmetPolicy } from '../controllers/HelmetPolicy'
import type { HelmetState } from '../controllers/HelmetState'
import type { HelmetOptions } from './helmet'

/** Args of the helmet `onRequest` hook (only the request part is used by `HelmetRuntime.handle`). */
export type HelmetHookArgs = Pick<RequestHookInput, 'router' | 'response'>

/** State of an app with the plugin, kept on the prototype of the app's compiled `AsterResponse`. */
export interface HelmetAppState {
  /** User options, without the `decorate` keys (policy cache). */
  readonly options: HelmetOptions
  /** App policy. */
  readonly policy: HelmetPolicy
  /** Plugin logger. */
  readonly logger: PluginLogger
  /** Warnings already logged (once per app). */
  readonly warned: Set<string>
  /**
   * Invalid route values already logged (objects or primitives such as a `true` written via
   * `RouteInspector.extend()` / `.helmet()` from untyped JS); they use the app policy. The valid ones stay in the `HelmetPolicy.for` cache.
   */
  readonly invalid: Set<unknown>
}

/** Compiled `AsterResponse` prototype with the app state (see `HelmetState.KEY`). */
export interface StatefulResponse {
  /** State of the app with the plugin. */
  readonly [HelmetState.KEY]?: HelmetAppState
}
