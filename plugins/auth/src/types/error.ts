import type { AuthStrategy } from '../controllers/AuthStrategy'

/** Optional details of an `AuthError` (challenges, strategy, scopes and cause). */
export interface AuthErrorDetails {
  /** Strategies tried: one `WWW-Authenticate` entry per strategy on the 401. */
  strategies?: readonly AuthStrategy<unknown>[]
  /** Strategy responsible for the failure (gets the challenge `error=`). */
  strategy?: AuthStrategy<unknown>
  /** Required scopes (`scope` parameter of the 403 `insufficient_scope`). */
  scopes?: readonly string[]
  /** Original cause (log only). */
  cause?: unknown
}
