import type { RequestHookInput } from '@asterflow/plugin'
import type { AnyAsterflow } from 'asterflow'

/**
 * The request-hook args read by `CorsRuntime` (`onRequest` / `onSend`).
 * Structural so it does not depend on the plugin definition.
 */
export type CorsHookArgs = Pick<RequestHookInput, 'router' | 'request' | 'response'> & {
  /** The app that owns the request (keys the per-app runtime state). */
  instance: AnyAsterflow
}
