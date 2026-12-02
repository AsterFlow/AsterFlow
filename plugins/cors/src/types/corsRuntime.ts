import type { RequestHookInput } from '@asterflow/plugin'
import type { Method, MethodProps } from '@asterflow/router'
import type { AnyAsterflow, RouteEntry } from 'asterflow'

/** Core route entry as seen by `CorsRuntime` (any method). */
export type CorsRouteEntry = RouteEntry<string, Method<MethodProps>>

/**
 * The request-hook args read by `CorsRuntime` (`onRequest` / `onSend`).
 * Structural so it does not depend on the plugin definition.
 */
export type CorsHookArgs = Pick<RequestHookInput, 'router' | 'request' | 'response'> & {
  /** The app that owns the request (keys the per-app runtime state). */
  instance: AnyAsterflow
}
