import { Mixin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import { RateLimiter } from './RateLimiter'

/**
 * Rate limit helper on `Request`, added by a mixin **once per app**.
 * Reads `this.rateLimit` (published by the plugin in `onRequest`) and resets the counter
 * of the policy that produced it (the route's, if it has `.rateLimit({...})`).
 */
@Mixin.target(AsterRequest, { name: 'RateLimitRequest' })
export class RateLimitRequestMixin extends Mixin.of(AsterRequest) {
  /**
   * Resets this request's client quota. Without a result (route without a limit, `skip`), does nothing;
   * throws if `rateLimit` did not come from a limiter (same rule as `RateLimiter.reset`).
   */
  async resetRateLimit(): Promise<void> {
    await RateLimiter.reset(this)
  }
}
