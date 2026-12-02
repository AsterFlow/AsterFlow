import type { PluginLogger } from '@asterflow/plugin'
import { HttpErrorBody, type AsterResponse } from '@asterflow/response'
import type {
  RateLimitConfig,
  RateLimitHandleArgs,
  RateLimitHeaderOptions,
  RateLimitRequest,
  RateLimitResult,
  RateLimitRoute,
  RateLimitStore
} from '../types/rateLimit'
import { ClientAddress } from './ClientAddress'
import { MemoryStore } from './MemoryStore'
import { RateLimitHeaders } from './RateLimitHeaders'
import { RateLimitPolicy } from './RateLimitPolicy'

/**
 * One limiter per app (created on `listen()` via `derive('rateLimiter')`):
 * keeps the store, the global policy and the per-route compiled policies.
 *
 * Fixed-size windows (`index = floor((now + offset) / window)`),
 * so the store only needs a counter with a TTL. With `staggerWindows`, the
 * offset is a hash of the client key: each client renews the quota at a
 * different instant (no synchronized burst at the window rollover). Every hit
 * counts, including the refused ones.
 */
export class RateLimiter {
  /** Limiter that owns each result published in `request.rateLimit` (used by `request.resetRateLimit()`). */
  static readonly #owners = new WeakMap<RateLimitResult, RateLimiter>()

  readonly config: RateLimitConfig
  readonly store: RateLimitStore
  readonly global: RateLimitPolicy
  /** Fixed header options of the app (a single object, not one per request). */
  readonly headerOptions: RateLimitHeaderOptions
  readonly #clock: () => number
  readonly #policies = new WeakMap<RateLimitRoute, RateLimitPolicy | null>()
  /** Policies by namespace, so `reset(result)` finds the right counter. Only grows with the routes. */
  readonly #namespaces = new Map<string, RateLimitPolicy>()
  #warnedMissingKey = false
  /** The store when it is the limiter's own `MemoryStore` (same clock): counted synchronously, with `now` passed in. */
  readonly #memory: MemoryStore | undefined

  /** Key of the counter shared by requests without an address (`onMissingKey: 'shared'`). Never an IP. */
  static readonly UNKNOWN_KEY = 'unknown'
  /** `Retry-After` (seconds) of the dependency failure 503: the client waits before trying again. */
  static readonly UNAVAILABLE_RETRY_AFTER = 1

  constructor(config: RateLimitConfig) {
    RateLimitPolicy.validateConfig(config)
    this.config = config
    this.#clock = config.clock ?? Date.now
    this.#memory = config.store ? undefined : new MemoryStore({ clock: this.#clock })
    this.store = config.store ?? this.#memory!
    this.global = RateLimitPolicy.from(config)
    this.headerOptions = Object.freeze({ headers: config.headers, legacyHeaders: config.legacyHeaders })
    this.#namespaces.set(this.global.namespace, this.global)
  }

  /**
   * Resets the request quota, failing loudly: throws if `request.rateLimit`
   * exists but did not come from a limiter (plugin not registered). Without a result
   * (route without a limit, `skip`), it does nothing.
   */
  static async reset(request: { rateLimit?: RateLimitResult }): Promise<void> {
    const result = request.rateLimit
    if (!result) return
    const owner = RateLimiter.#owners.get(result)
    if (!owner) throw new Error('rate-limit: request.rateLimit has no owning limiter; is rateLimitPlugin registered?')
    await owner.reset(result)
  }

  /** Limiter that produced `result` (or `undefined` if it did not come from a limiter). */
  static ownerOf(result: RateLimitResult): RateLimiter | undefined {
    return RateLimiter.#owners.get(result)
  }

  /**
   * Stable offset of `key` within the window (32-bit FNV-1a mod window):
   * spreads the quota renewal across clients.
   */
  static offset(key: string, windowMs: number): number {
    let hash = 0x811c9dc5
    for (let index = 0; index < key.length; index++) {
      hash ^= key.charCodeAt(index)
      hash = Math.imul(hash, 0x01000193)
    }
    return (hash >>> 0) % windowMs
  }

  /**
   * ms until a new hit fits in the sliding window (each hit also counts):
   * - there is still room in the current window (`count < limit`): waits for the weight of the
   *   previous window to drop: `prev * (W - e') / W + count + 1 <= limit`;
   * - otherwise: the next window, with the current one as previous: `count * (W - e') / W + 1 <= limit`.
   */
  static slidingRetry(limit: number, windowMs: number, elapsed: number, count: number, previous: number): number {
    if (limit === 0) return windowMs - elapsed
    if (count < limit && previous > 0) {
      const target = windowMs * (1 - (limit - 1 - count) / previous)
      return Math.max(0, Math.ceil(target - elapsed))
    }
    return Math.ceil(windowMs - elapsed + windowMs * Math.max(0, 1 - (limit - 1) / count))
  }

  /**
   * Route policy: global without a route (404) or without `.rateLimit()`, `null` with
   * `.rateLimit(false)`, or the route's own policy (namespace `route:<methods>:<path>`).
   */
  policyFor(route?: RateLimitRoute): RateLimitPolicy | null {
    if (!route) return this.global
    let policy = this.#policies.get(route)
    if (policy !== undefined) return policy
    const options = route.definition.extensions.rateLimit
    if (options === false) policy = null
    else if (options === undefined) policy = this.global
    else {
      policy = RateLimitPolicy.from(this.config, options, `route:${route.methods.join(',')}:${route.path}`)
      this.#namespaces.set(policy.namespace, policy)
    }
    this.#policies.set(route, policy)
    return policy
  }

  /** Default key: client address (see `ClientAddress`). Synchronous: no Promise per request. */
  resolveKey(request: RateLimitRequest): string | undefined {
    return ClientAddress.resolve(request, this.config)
  }

  /** Counts a hit for `key` and decides whether it passes. */
  async consume(key: string, policy: RateLimitPolicy = this.global): Promise<RateLimitResult> {
    return this.#count(key, policy)
  }

  /**
   * `consume` core: synchronous with the limiter's own `MemoryStore` (no Promise
   * per request, a single clock read shared with the store); otherwise async.
   */
  #count(key: string, policy: RateLimitPolicy): RateLimitResult | Promise<RateLimitResult> {
    const memory = this.#memory
    if (!memory) return this.#countAsync(key, policy)
    const now = this.#clock()
    const { index, elapsed } = this.#window(key, policy.windowMs, now)
    const sliding = policy.algorithm === 'sliding-window'
    const untilEnd = policy.windowMs - elapsed
    const count = memory.increment(policy.bucketKey(key, index), sliding ? untilEnd + policy.windowMs : untilEnd, now)
    const previous = sliding ? memory.get(policy.bucketKey(key, index - 1), now) ?? 0 : 0
    return RateLimiter.#result(key, policy, elapsed, count, previous)
  }

  /** `#count` with an external (possibly async) store: every total is validated. */
  async #countAsync(key: string, policy: RateLimitPolicy): Promise<RateLimitResult> {
    const { windowMs } = policy
    const { index, elapsed } = this.#window(key, windowMs, this.#clock())
    const untilEnd = windowMs - elapsed
    const sliding = policy.algorithm === 'sliding-window'

    // The previous window must survive the whole next one in the sliding window.
    const count = RateLimiter.#checkCount(await this.store.increment(policy.bucketKey(key, index), sliding ? untilEnd + windowMs : untilEnd), 1, 'increment')
    const previous = sliding
      ? RateLimiter.#checkCount((await this.store.get(policy.bucketKey(key, index - 1))) ?? 0, 0, 'get')
      : 0
    return RateLimiter.#result(key, policy, elapsed, count, previous)
  }

  /** Decision of a hit from the current (`count`) and previous (`previous`, sliding only) window totals. */
  static #result(key: string, policy: RateLimitPolicy, elapsed: number, count: number, previous: number): RateLimitResult {
    const { limit, windowMs } = policy
    const untilEnd = windowMs - elapsed
    const sliding = policy.algorithm === 'sliding-window'
    let estimate = count
    let retryAfterMs = untilEnd
    if (sliding) {
      estimate = previous * (untilEnd / windowMs) + count
      retryAfterMs = RateLimiter.slidingRetry(limit, windowMs, elapsed, count, previous)
    }

    const allowed = estimate <= limit
    return {
      key,
      policy: policy.name,
      namespace: policy.namespace,
      limit,
      remaining: Math.max(0, Math.floor(limit - estimate)),
      count,
      // Sliding: the current hit still weighs on the whole next window; the quota only fully returns after it.
      resetMs: allowed ? (sliding ? untilEnd + windowMs : untilEnd) : retryAfterMs,
      retryAfterMs: allowed ? 0 : retryAfterMs,
      allowed
    }
  }

  /**
   * Resets the quota (current and previous windows). With a `RateLimitResult` (e.g.
   * `request.rateLimit`), resets the counter of the policy that produced it — including
   * the one of a route with `.rateLimit({...})`. With a key, uses `policy` (default: the global one).
   */
  async reset(target: string | RateLimitResult, policy?: RateLimitPolicy): Promise<void> {
    let key: string
    if (typeof target === 'string') {
      key = target
      policy ??= this.global
    } else {
      key = target.key
      policy = this.#namespaces.get(target.namespace)
      if (!policy) throw new TypeError(`rate-limit: unknown policy namespace "${target.namespace}" (result from another limiter?)`)
    }
    const { index } = this.#window(key, policy.windowMs, this.#clock())
    await this.store.reset(policy.bucketKey(key, index))
    await this.store.reset(policy.bucketKey(key, index - 1))
  }

  /**
   * `onRequest` flow: policy → address → `skip` → key → count →
   * 429. Returns the response only when the request must stop here. Errors in
   * `skip`, `keyGenerator` or the store follow `failOpen`. The headers go out in
   * `onSend` (`applyHeaders`), so they apply to any final response.
   */
  handle({ request, response, router, logger }: RateLimitHandleArgs): AsterResponse | undefined | Promise<AsterResponse | undefined> {
    let policy: RateLimitPolicy | null
    let address: string | undefined
    try {
      policy = this.policyFor(router)
      if (!policy) return undefined
      // Address read BEFORE any await: on Node, `socket.remoteAddress`
      // becomes `undefined` when the client closes the connection, and an async `skip`
      // would give it time for that (request without a key = no limit).
      address = policy.keyGenerator ? undefined : this.resolveKey(request)
    } catch (error) {
      return this.#fail(response, logger, 'Rate limit key resolution failed', 'RATE_LIMIT_KEY_ERROR', error)
    }
    // Fast path: nothing user-supplied to await (no `skip`, no `keyGenerator`), so no Promise unless the store is async.
    if (this.config.skip || policy.keyGenerator) return this.#handleAsync(request, response, router, logger, policy, address)
    return this.#decide(request, response, logger, policy, address)
  }

  /** `handle` with `skip` and/or `keyGenerator` (possibly async user code). */
  async #handleAsync(
    request: RateLimitHandleArgs['request'],
    response: AsterResponse,
    router: RateLimitHandleArgs['router'],
    logger: PluginLogger,
    policy: RateLimitPolicy,
    address: string | undefined
  ): Promise<AsterResponse | undefined> {
    let key: string | undefined
    try {
      if (await this.config.skip?.(request, router)) return undefined
      key = policy.keyGenerator ? await policy.keyGenerator(request) : address
    } catch (error) {
      return this.#fail(response, logger, 'Rate limit key resolution failed', 'RATE_LIMIT_KEY_ERROR', error)
    }
    return this.#decide(request, response, logger, policy, key)
  }

  /** Key resolved: missing-key handling, count and 429. Synchronous unless the store is async. */
  #decide(
    request: RateLimitHandleArgs['request'],
    response: AsterResponse,
    logger: PluginLogger,
    policy: RateLimitPolicy,
    key: string | undefined
  ): AsterResponse | undefined | Promise<AsterResponse | undefined> {
    if (!key) {
      if (policy.keyGenerator) {
        // A `keyGenerator` without a key is a deliberate (documented) exemption, not a missing address.
        logger.debug('keyGenerator returned no key; request not rate limited', { Policy: policy.name })
        return undefined
      }
      const fallback = this.#missingKey(request, response, logger)
      if (typeof fallback !== 'string') return fallback
      key = fallback
    }

    let result: RateLimitResult | Promise<RateLimitResult>
    try {
      result = this.#count(key, policy)
    } catch (error) {
      return this.#fail(response, logger, 'Rate limit store failed', 'RATE_LIMIT_STORE_ERROR', error)
    }
    if (result instanceof Promise) {
      return result.then(
        (value) => this.#publish(request, response, logger, policy, value),
        (error: unknown) => this.#fail(response, logger, 'Rate limit store failed', 'RATE_LIMIT_STORE_ERROR', error)
      )
    }
    return this.#publish(request, response, logger, policy, result)
  }

  /** Publishes `request.rateLimit` and answers 429 when the hit is refused. */
  #publish(
    request: RateLimitHandleArgs['request'],
    response: AsterResponse,
    logger: PluginLogger,
    policy: RateLimitPolicy,
    result: RateLimitResult
  ): AsterResponse | undefined {
    RateLimiter.#owners.set(result, this)
    request.extend({ rateLimit: result })
    if (result.allowed) return undefined

    logger.debug('Request rate limited', { Key: result.key, Policy: policy.name, Count: result.count, Limit: result.limit })
    return response.tooManyRequests(HttpErrorBody.create(429, 'RATE_LIMITED', this.config.message, {
      limit: result.limit,
      windowMs: policy.windowMs,
      retryAfter: RateLimitHeaders.seconds(result.retryAfterMs)
    }))
  }

  /**
   * `onSend` flow: writes the headers of the `request.rateLimit` produced by
   * this limiter on the response that actually goes out (includes 404, 422, 500, the 429 and
   * responses replaced by other plugins).
   */
  applyHeaders(request: RateLimitRequest, response: AsterResponse): void {
    const result = request.rateLimit
    if (!result || RateLimiter.ownerOf(result) !== this) return
    RateLimitHeaders.apply(response, result, this.#namespaces.get(result.namespace)!, this.headerOptions)
  }

  /** Index and elapsed time of the window of `key` now (with the `staggerWindows` offset). */
  #window(key: string, windowMs: number, clock: number): { index: number, elapsed: number } {
    const now = clock + (this.config.staggerWindows ? RateLimiter.offset(key, windowMs) : 0)
    const index = Math.floor(now / windowMs)
    return { index, elapsed: now - index * windowMs }
  }

  /**
   * Default resolver without an address. Socket already destroyed: the client left,
   * so the request stops here (499, never delivered) instead of running the
   * handler without counting. Otherwise follows `onMissingKey`: `shared` counts everything in one
   * common counter (`UNKNOWN_KEY`), `reject` answers 400 and `allow` lets it pass.
   */
  #missingKey(request: RateLimitRequest, response: AsterResponse, logger: PluginLogger): AsterResponse | string | undefined {
    if (ClientAddress.isClosed(request.raw)) {
      logger.debug('Client closed the connection before its address was read; request dropped')
      // 499 (nginx convention): `CLIENT_CLOSED_REQUEST` label in the core; no dedicated helper.
      return response.status(499).send(HttpErrorBody.create(499, 'CLIENT_CLOSED_REQUEST', 'Client closed the connection'))
    }
    const mode = this.config.onMissingKey
    if (!this.#warnedMissingKey) {
      this.#warnedMissingKey = true
      logger.warn(`Unable to determine client address; requests without an address are handled with onMissingKey "${mode}"`, {
        Solution: 'Set `trustProxy` behind a reverse proxy, or provide a `keyGenerator`.'
      })
    }
    if (mode === 'allow') return undefined
    if (mode === 'reject') return response.badRequest(HttpErrorBody.create(400, 'RATE_LIMIT_NO_KEY', 'Unable to identify the client'))
    return RateLimiter.UNKNOWN_KEY
  }

  /**
   * Dependency failure (store, `skip`, `keyGenerator`): logs and, with
   * `failOpen`, lets it pass; otherwise 503 with `Retry-After` (temporary
   * unavailability, RFC 9110 §10.2.3 and §15.6.4).
   */
  #fail(response: AsterResponse, logger: PluginLogger, message: string, code: string, error: unknown): AsterResponse | undefined {
    logger.error(message, error, { 'Fail Open': this.config.failOpen })
    if (this.config.failOpen) return undefined
    response.setHeader('Retry-After', String(RateLimiter.UNAVAILABLE_RETRY_AFTER))
    return response.serviceUnavailable(HttpErrorBody.create(503, code, 'Rate limit unavailable'))
  }

  /**
   * Validates the total returned by the store (e.g. Redis returning a string): outside
   * a safe integer >= `min`, throws `TypeError`, handled as a store failure.
   */
  static #checkCount(value: unknown, min: number, method: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
      throw new TypeError(`rate-limit: store.${method}() must return an integer >= ${min} (received ${typeof value} ${String(value)})`)
    }
    return value
  }
}
