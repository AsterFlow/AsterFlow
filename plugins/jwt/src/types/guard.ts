import type { Method, MethodProps } from '@asterflow/router'
import type { AnyAsterflow, RouteEntry } from 'asterflow'
import type { JWT } from '../controllers/JWT'
import type { JWTPayload, JWTPluginConfig } from './jwt'

/** Plugin context after `listen()`: the config plus the instance created by `derive`. */
export type JWTGuardContext = JWTPluginConfig & { jwt: JWT<JWTPayload> }

/**
 * The `beforeInitialize` args read by `JWTGuard.register`.
 * Structural so it does not depend on the plugin definition.
 */
export interface JWTSetupArgs {
  /** The app being initialized (its registered routes). */
  instance: AnyAsterflow
  /** Plugin context with the `JWT` created by `derive`. */
  context: JWTGuardContext
}

/** Core route entry as seen by `JWTGuard.register` (any method). */
export type JWTRouteEntry = RouteEntry<string, Method<MethodProps>>
