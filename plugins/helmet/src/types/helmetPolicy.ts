import type { HelmetPolicy } from '../controllers/HelmetPolicy'

/** Cache entry of `HelmetPolicy.for`: the app policy and the route policies derived from it. */
export interface HelmetPolicyCacheEntry {
  /** App policy. */
  readonly policy: HelmetPolicy
  /** Route policies, indexed by the route options object. */
  readonly routes: WeakMap<object, HelmetPolicy>
}
