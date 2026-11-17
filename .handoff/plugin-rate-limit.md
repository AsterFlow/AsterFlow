## STATUS: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16. Fase de testes extensivos concluída.

- `bun test --coverage test/rate-limit*.test.ts`: 91 pass / 0 fail; todos os 8 arquivos em plugins/rate-limit/src com 100.00% lines e 100.00% funcs (ClientAddress, MemoryStore, RateLimitHeaders, RateLimitPolicy, RateLimitRequestMixin, RateLimiter, rateLimitExtension, index).
- tstyche test-d/rate-limit.test-d.ts: 5/5 (33 assertions). eslint escopado: limpo. typecheck: nenhum erro em caminhos do rate-limit.
- Fail-closed usa `response.serviceUnavailable(errorBody(503, ...))`; chave padrão via `request.getIp()`; mitigação de rotação IPv6 via `ipv6Subnet` (padrão /56, configurável /64 ou false) + aviso documentado; nenhum aviso ASTERFLOW_RATE_LIMIT_LIVE_EVICTION vaza nos testes.
- Suíte completa `bun test test`: 1027 pass / 1 fail (`units > AuthGuard standalone`, do workflow do plugin auth — não é deste plugin).
- coreRequests restantes: nenhum.

---

# @asterflow/rate-limit — estado ao parar

Workflow de origem: `asterflow-plugins-dev` (run wf_1af13c25-21f).

### Design (fase de pesquisa)

**summary**

Read-only research is finished for @asterflow/rate-limit. Proposed design: a single `onRequest` hook does the limiting. The core reuses one AsterResponse object through every path of handleRequest, so headers set in that hook reach 200, 404, 422 and 500 responses (core/src/controllers/Asterflow.ts:118-145). The hook runs before the 404 check (lines 123-130), so unknown paths are limited too. `derive('rateLimiter', ...)` builds a RateLimiter for each app at listen(), so a default MemoryStore is never shared between apps through the shared defaultConfig object (Plugin.ts:21,38,92). A per-route `.rateLimit({...} | false)` is added through RouteExtensions, the same way plugins/multipart/src/controllers/multipartExtension.ts does it. No mixin is needed. Algorithms: fixed window and sliding window (the Cloudflare weighted-counter approximation). Both run on one TTL-counter Store interface (`increment(key, ttlMs)`), so Redis (INCR + PEXPIRE NX) could be plugged in later. MemoryStore uses no timers: it cleans up old keys as requests arrive and takes an injectable clock. Header formats: `draft-11`, the current IETF draft-ietf-httpapi-ratelimit-headers-11 from 2026-05-23 (`RateLimit-Policy: "default";q=100;w=60` plus `RateLimit: "default";r=42;t=17`); `draft-6` (RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset and RateLimit-Policy); `false`; and optional legacy `X-RateLimit-*`. Retry-After goes on 429 responses. Rejections use errorBody(429, 'RATE_LIMITED', ...). Client IP lookup is a ClientAddress class with static methods. It reads the Forwarded header (RFC 7239) and X-Forwarded-For only when trustProxy is set, counting trusted hops from the right. Otherwise it uses raw.ip (Express/Fastify) or raw.socket.remoteAddress (Node). It turns ::ffff:a.b.c.d into IPv4 and masks IPv6 to /56 by default. Bun gives no client IP because the adapter drops the server argument (packages/adapter/src/adapters/bun.ts:36). So on Bun without trustProxy or keyGenerator, requests pass through unlimited and one warning is logged; this limitation is documented and listed as a core request.

**publicApi**

Package @asterflow/rate-limit, src/index.ts exports:

```ts
export const rateLimitPlugin = Plugin
  .create({ name: 'rate-limit' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<RateLimitConfig>(RateLimitPolicy.DEFAULTS)
  .derive('rateLimiter', (context) => new RateLimiter(context))
  .on('onRequest', async ({ request, response, router, context, logger }) => { ... })
export default rateLimitPlugin
export * from './controllers/RateLimiter'      // class RateLimiter
export * from './controllers/RateLimitPolicy'  // class RateLimitPolicy (+ static DEFAULTS, static validate)
export * from './controllers/MemoryStore'      // class MemoryStore implements RateLimitStore
export * from './controllers/ClientAddress'    // class ClientAddress (static only)
export * from './controllers/RateLimitHeaders' // class RateLimitHeaders (static apply)
export type * from './types/rateLimit'
import './controllers/rateLimitExtension'
import './types/asterflow.d.ts'
```

Types (src/types/rateLimit.ts, type-only):
```ts
type Awaitable<T> = T | Promise<T>
type RateLimitAlgorithm = 'fixed-window' | 'sliding-window'
type RateLimitHeaderFormat = 'draft-11' | 'draft-6' | false
interface RateLimitStore {
  /** Atomic +1. If the key is new or expired, start at 1 with the given TTL. Returns the new count. */
  increment(key: string, ttlMs: number): Awaitable<number>
  get(key: string): Awaitable<number | undefined>
  reset(key: string): Awaitable<void>
}
interface RateLimitOptions {            // per-route override and the base of the config
  limit: number                         // requests allowed per window (integer >= 0)
  window: number                        // ms (> 0, finite)
  algorithm?: RateLimitAlgorithm
  name?: string                         // policy name for the draft-11 headers (sf-string, printable ASCII)
  keyGenerator?: (request: AsterRequest<any>) => Awaitable<string | undefined>
}
interface RateLimitConfig extends Required<Omit<RateLimitOptions, 'keyGenerator'>> {
  keyGenerator?: RateLimitOptions['keyGenerator']
  skip?: (request: AsterRequest<any>, route?: RouteEntry) => Awaitable<boolean>
  store?: RateLimitStore                // default: a new MemoryStore for each app (made in derive)
  headers: RateLimitHeaderFormat        // default 'draft-11'
  legacyHeaders: boolean                // X-RateLimit-*; default false
  trustProxy: boolean | number          // default false
  ipv6Subnet: number | false            // default 56
  message: string                       // default 'Too many requests, please try again later.'
  failOpen: boolean                     // default true: on a store error, log it and let the request through
  clock?: () => number                  // default Date.now (lets tests control time)
}
interface RateLimitResult {             // also published on request.rateLimit
  key: string; policy: string; limit: number; remaining: number; count: number
  resetMs: number      // ms until the current window ends
  retryAfterMs: number // 0 when allowed
  allowed: boolean
}
```
Defaults (static RateLimitPolicy.DEFAULTS, a runtime value): limit 60, window 60_000, algorithm 'fixed-window', name 'default', headers 'draft-11', legacyHeaders false, trustProxy false, ipv6Subnet 56, message as above, failOpen true.

Classes:
- `new MemoryStore({ clock?, sweepIntervalMs? = 60_000 })` with increment/get/reset, `get size(): number` and `clear()`. It never creates a timer.
- `new RateLimiter(config)` takes the full plugin config and validates it with RateLimitPolicy.validate (throws TypeError). Methods: `resolveKey(request): Promise<string | undefined>`; `consume(key, policy): Promise<RateLimitResult>`; `reset(key, policy?)`, which deletes the current and previous window buckets; `policyFor(route?): RateLimitPolicy | null`, cached in a WeakMap per route extension object.
- `RateLimitPolicy`: readonly fields limit, windowMs, algorithm, name and keyGenerator; `static validate(options)`; `static from(base, override?)`; `bucketKey(clientKey, windowIndex)`.
- `ClientAddress` static methods: `resolve(request, { trustProxy, ipv6Subnet })`, `fromForwarded(header)`, `fromXForwardedFor(header, trustProxy)`, `fromRaw(raw)`, `normalize(ip, ipv6Subnet)`.
- `RateLimitHeaders.apply(response, result, { headers, legacyHeaders, windowMs })` returns the response.

Route extension, called before `.handler()`:
```ts
new Method({ path: '/login', methods: ['post'] })
  .rateLimit({ limit: 5, window: 60_000, algorithm: 'sliding-window' })
  .handler(({ request, response }) => response.success({ remaining: request.rateLimit?.remaining }))
new Method({ path: '/health' }).rateLimit(false).handler(...)
```
Augmentation in src/types/asterflow.d.ts:
```ts
declare module '@asterflow/router' {
  interface RouteExtensions { rateLimit?: RateLimitOptions | false }
  interface MethodClass<Props extends MethodProps = DefaultMethodProps> { rateLimit(options: RateLimitOptions | false): MethodClass<Props> }
}
declare module '@asterflow/request' { interface AsterRequest { rateLimit?: RateLimitResult } }
```
App usage:
```ts
const app = new AsterFlow().use(rateLimitPlugin, { limit: 100, window: 60_000, trustProxy: 1 })
// manual reset inside a handler: plugins.rateLimiter.reset(key)
```

**mechanism**

Framework evidence:
- Hook order: Asterflow.handleRequest (core/src/controllers/Asterflow.ts:118-145) runs every plugin's onRequest at lines 123-128 before the 404 check at line 130. A returned AsterResponse short-circuits the request (isAsterResponse, line 126). `router` is the RouteEntry, or undefined when no route matches. onResponse runs only after a successful handler (lines 134-137), so it cannot see 404, 422, short-circuits or thrown errors.
  - Decision: do all limiting in onRequest. Do NOT implement skipFailedRequests or skipSuccessfulRequests; that is a core request.
- Shared response object: the same `response` object is used for notFound (line 130), validationError (line 166), internalServerError (line 144) and `return response` (line 138). handleRequest returns that object whatever the handler returns. setHeader (packages/response/src/controllers/Response.ts:119-136) replaces `context` but copies the existing headers in, and json() and file() also copy them (lines 64-71 and 97-104). serialize() writes context.header with Headers.set (lines 160-163, case-insensitive).
  - So `response.setHeader(...)` inside onRequest reaches 200, 404, 422 and 500 responses. A Response mixin on serialize is NOT needed. The only exception is adapter-level errors, where Adapter.dispatch builds a fresh response (packages/adapter/src/controllers/Adapter.ts:35); losing headers there is acceptable.
- Per-app state: Plugin.config copies its defaults into one shared defaultConfig object (packages/plugin/src/controllers/Plugin.ts:21,38). build() shallow-merges that into a new context for each app.use() (line 92). Resolvers from derive run in listen() (Asterflow.ts:108-111) and are merged into plugin.context. That merged context is also passed to handlers as `plugins` (line 214).
  - Decision: never put `store: new MemoryStore()` in the defaults, because one instance would be shared by every app. Instead `.derive('rateLimiter', (ctx) => new RateLimiter(ctx))` creates `ctx.store ?? new MemoryStore({ clock: ctx.clock })`, once per app. Invalid config throws at listen(). Handlers get `plugins.rateLimiter` for manual reset.
  - Note: the config shallow merge forces a flat config shape, and handler `plugins` is one flat map shared by all plugins, so names like `limit` or `window` could collide with another plugin's keys.
- Per-route options follow the multipart pattern:
  - Runtime: `MethodClass.prototype.rateLimit = function (this: MethodClass, options) { RateLimitPolicy.validate(options) when it is not false; return this.extend({ rateLimit: options }) }` (pattern from plugins/multipart/src/controllers/multipartExtension.ts:6-8; MethodClass.extend is at packages/router/src/controllers/Method.ts:71-75). Calling validate here makes bad options fail when the route is defined.
  - Types: augment RouteExtensions and MethodClass (pattern from plugins/multipart/src/types/asterflow.d.ts:28-40; RouteExtensions is at packages/router/src/types/method.ts:31). Builders are hidden after `.handler()` (Method.ts:105-108), so `.rateLimit()` must come before `.handler()`.
  - At request time, read `router?.route.extensions.rateLimit`.
  - Semantics: false disables limiting for that route. An options object REPLACES the global policy, merged over the global algorithm, name and keyGenerator, and gets its own bucket namespace `route:<methods>:<path>`. No route, or a route without the extension, uses the global policy with namespace `global`. RateLimiter.policyFor caches each compiled RateLimitPolicy in a WeakMap keyed by the extension object, following the parser cache in plugins/multipart/src/index.ts:26-35.
- onRequest flow:
  1. `if (await context.skip?.(request, router)) return`
  2. `policy = limiter.policyFor(router)`; if it is null, return.
  3. `key = await (policy.keyGenerator ?? limiter.resolveKey)(request)`. If key is undefined, warn once per limiter ('Unable to determine client address' plus a Solution field, following the logger style at Asterflow.ts:157-160) and return.
  4. `try { result = await limiter.consume(key, policy) } catch (err) { logger.error(...); if (context.failOpen) return; return response.status(500)...internalServerError(errorBody(500,'RATE_LIMIT_STORE_ERROR', ...)) }`. The 500 builder used must be confirmed against the response typing.
  5. `request.extend({ rateLimit: result })`, then `RateLimitHeaders.apply(response, result, context)`.
  6. If not result.allowed: `return response.tooManyRequests(errorBody(429, 'RATE_LIMITED', context.message, { limit, windowMs, retryAfter: seconds }))`. tooManyRequests is at Response.ts:115 and errorBody at packages/response/src/utils/errorBody.ts:26; the 429 label TOO_MANY_REQUESTS comes from types/error.ts.
  7. Log a debug line on rejection.
- Algorithms, using time from config.clock:
  - Shared: idx = floor(now / W); windowEnd = (idx+1)*W; bucket = `${ns}:${key}:${idx}`; count = await store.increment(bucket, 2*W).
  - The TTL is 2W so the previous window survives for the sliding calculation. Aligned windows make the store a plain TTL counter that Redis can implement atomically.
  - Fixed: allowed = count <= limit; remaining = max(0, limit-count); retryAfterMs = allowed ? 0 : windowEnd-now.
  - Sliding (Cloudflare approximation): prev = (await store.get(prevBucket)) ?? 0; elapsed = now - idx*W; est = prev*(W-elapsed)/W + count; allowed = est <= limit; remaining = max(0, floor(limit-est)).
  - Sliding retry when rejected:
    - If count < limit: need prev*(W-e')/W + count + 1 <= limit, so e' = W*(1-(limit-1-count)/prev) and retry = e'-elapsed.
    - Otherwise: retry = (windowEnd-now) + W*max(0, 1-(limit-1)/count).
    - Clamp the result to at least 1000 ms when rejected.
  - Every hit counts, including rejected ones. This keeps increment atomic and matches express-rate-limit and Cloudflare; it is documented.
- MemoryStore: Map<string, { count, expiresAt }>. increment and get treat an expired entry as missing. Each call checks `if (now >= nextSweep)` and then removes expired keys and sets nextSweep = now + sweepIntervalMs. Without timers nothing leaks and unref() is not needed, and the clock can be injected.
- ClientAddress.resolve:
  - If trustProxy is set: read the Forwarded header (RFC 7239) and take each element's `for=` value, unquoting, stripping `[v6]:port` and `v4:port`, and rejecting `unknown` and `_obfuscated`. If there is no usable Forwarded value, read x-forwarded-for. Header names are lowercase in the request adapters (packages/request/src/utils/headers.ts:4-8, adapters/bun.ts getHeaders).
  - Picking an entry: trustProxy true takes the leftmost valid entry. A number n takes list[max(0, len-n)], the entry added by the outermost of the n trusted proxies; this resists spoofing.
  - Without trustProxy, or with no valid header: raw.ip if it is a string (express and fastify already apply their own trust settings), else raw.socket?.remoteAddress (Node IncomingMessage). The raw types are listed in packages/request/src/types/request.ts:6-11.
  - Bun's raw is a web Request with no address, so the result is undefined.
  - normalize: check with node:net isIP; turn ::ffff:a.b.c.d into IPv4; drop the %zone; expand `::` and mask IPv6 to ipv6Subnet bits, giving `<prefix>/56`.
- Why no mixin: hooks are enough. Adding request.rateLimit costs one property per request (request.extend, Request.ts:24-27). A Request mixin method would add nothing, and an AsterFlowInstance or Response mixin would be more invasive than needed.

**specNotes**

- IETF draft-ietf-httpapi-ratelimit-headers-11 (2026-05-23, https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/):
  - RateLimit-Policy is a Structured Field List: `"name";q=<int>;w=<int seconds>` (§3; q required §3.1.1, w non-zero integer seconds §3.1.3).
  - RateLimit is `"name";r=<int remaining>;t=<int delay-seconds>` (§4; r required §4.1.1, t delay-seconds not a timestamp §4.1.2).
  - Emit w = max(1, ceil(windowMs/1000)), r = remaining, t = ceil(resetMs/1000); on a 429, t = Retry-After seconds.
  - Policy names are sf-strings (RFC 9651 §3.3.3, https://www.rfc-editor.org/rfc/rfc9651#section-3.3.3): printable ASCII 0x20-0x7E only, with `\` and `"` escaped. Validate in RateLimitPolicy.validate.
  - §6: Retry-After SHOULD NOT be earlier than the end of the effective window. §7: Retry-After takes precedence. That is why t is aligned to Retry-After on a 429.
  - Values are informative only and are not a service guarantee (§1.1).
- Legacy draft-06 format, the one express-rate-limit uses as 'draft-6' (https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-ratelimit-headers-06, https://express-rate-limit.mintlify.app/reference/configuration): `RateLimit-Limit: <limit>`, `RateLimit-Remaining: <n>`, `RateLimit-Reset: <delta seconds>`, `RateLimit-Policy: <limit>;w=<seconds>`. Legacy X-RateLimit-Limit, X-RateLimit-Remaining and X-RateLimit-Reset (delta seconds, matching express-rate-limit) are opt-in.
- 429 Too Many Requests (RFC 6585 §4, https://www.rfc-editor.org/rfc/rfc6585#section-4): the response MAY include Retry-After, should explain the condition, and MUST NOT be cached (a `Cache-Control: no-store` header on the 429 is optional).
- Retry-After (RFC 9110 §10.2.3, https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3): use the delay-seconds form, a non-negative integer number of seconds, so ceil the value and keep it at least 1.
- Forwarded (RFC 7239 §4-6, https://www.rfc-editor.org/rfc/rfc7239):
  - Elements are comma-separated, pairs are separated by `;`, and parameter names are case-insensitive.
  - `for` values may be quoted. IPv6 appears as `"[2001:db8::1]:4711"`, and `unknown` or `_obfuscated` identifiers are not addresses.
  - Proxies append entries, so the rightmost entries are the most trustworthy.
- X-Forwarded-For (https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Forwarded-For): the leftmost entry is client-controlled and can be spoofed. With N trusted proxies, use the entry N positions from the right. Never trust the header unless trustProxy is configured; default false.
- Sliding window counter (Cloudflare, https://blog.cloudflare.com/counting-things-a-lot-of-different-things/): rate = prev * (W - elapsed)/W + current.
- IPv6 clients usually own a /64 or larger prefix, so key by prefix. express-rate-limit uses ipv6Subnet default 56 and warns outside 32-64 (https://express-rate-limit.mintlify.app/reference/configuration).
- Bun exposes the client address only through `server.requestIP(req)` (https://bun.sh/docs/api/http). The AsterFlow Bun adapter ignores the `server` argument (packages/adapter/src/adapters/bun.ts:36), so this is a documented limitation.

**edgeCases**

- Unknown path (router undefined): the global policy still applies, so 404 scans are limited, and rate headers appear on the 404 response.
- Route with .rateLimit(false): no counting, no headers, no request.rateLimit.
- Route override: the route gets its own bucket namespace and does not consume the global quota (it replaces the global policy, it does not stack). Two routes with the same options keep separate counters.
- skip() returns true or resolves true: no counting and no headers. skip receives the RouteEntry so it can skip OPTIONS preflight. Recommend registering the cors plugin before rate-limit, because onRequest runs in registration order (Asterflow.ts:123).
- keyGenerator resolves undefined or '': fall back to treating the client key as missing: warn once and pass the request through.
- No client address (Bun raw web Request, or a raw object without ip or socket): warn once per app, not once per request, and pass the request through.
- trustProxy true with a spoofed X-Forwarded-For takes the leftmost entry (documented as unsafe). trustProxy as a number n with fewer than n entries uses index 0. Invalid or garbage entries, `unknown`, or `_hidden` fall back to the socket address.
- Forwarded header with a quoted IPv6 and port (`for="[2001:db8::1]:80"`), an IPv4 with port, mixed-case `For=`, or several elements.
- IPv4-mapped IPv6 `::ffff:10.0.0.1` normalizes to `10.0.0.1`. IPv6 with a zone id `fe80::1%eth0` drops the zone. Masking: `2001:db8:abcd:12ff::1` with /56 becomes `2001:db8:abcd:1200::/56`. `ipv6Subnet: false` keeps the full address. Masking handles a `::` at the start, middle or end.
- limit 0: every request is rejected and Retry-After equals the time to the window end. A negative, NaN, fractional or Infinity limit, or a window <= 0 or not finite, throws a TypeError at listen() for global config and at .rateLimit() for routes. A policy name with a non-ASCII character or a control character throws.
- Window boundary: a hit at exactly idx*W starts a new fixed window. A sliding window just after the boundary weights the previous count at almost 1.
- A sliding window where the current count is already at or above the limit uses the next-window Retry-After formula. Whenever a request is rejected, Retry-After is at least 1 second.
- Store throws: with failOpen true (default), log an error and let the request through without headers. With failOpen false, return a 500 errorBody with code RATE_LIMIT_STORE_ERROR. An async store whose promises reject behaves the same way.
- Expired MemoryStore entries are restarted on increment and get returns undefined for them. The cleanup removes them only when the sweep interval has passed. No setInterval or setTimeout is ever created, so tests cannot leak timers.
- A shared custom store across apps works and the counts are shared. The default MemoryStore is per app (two apps that use the plugin keep separate counts).
- Two plugin instances (app.use twice with different configs) write the same flat context keys, so the last one wins in handler `plugins`. Document this.
- Rejected requests still count (every hit counts), so a client that keeps hammering stays rejected. Documented.
- The handler throws after an allowed request: the 500 response still carries the RateLimit headers, because it is the same response object (Asterflow.ts:144).
- A schema validation failure (422) still carries the headers.
- Plugin order with multipart: a rejected request is answered before its multipart body is parsed, as long as rate-limit is registered before multipart. Document this order.

**testPlan**

- Test harness (pattern from test/mixin.test.ts:153-167):
- `driver = new Adapter({ runtime: Runtime.Node, listen: () => {} })` and `app = new AsterFlow({ driver }).use(rateLimitPlugin, cfg).controller(...)`, then `await Reflect.apply(app.listen, app, [{}])`.
- A `call(app, path, { headers, raw })` helper builds `new (app.classes.get(Request))(rawObj, { getBody, getHeaders, getMethod, getPathname })`. rawObj is either a fake Node raw `{ socket: { remoteAddress } }` or an express/fastify raw `{ ip }`. Dispatch with `app.driver.dispatch(req, (r) => r)` and assert getStatus(), context.header and body.
- Use an injected `clock: () => now` with a mutable `now` for deterministic windows. Never use real sleeps.
- test/rate-limit-units.test.ts - MemoryStore:
- increment starts at 1 and accumulates.
- After the TTL passes (advance the clock), increment restarts at 1 and get returns undefined.
- reset deletes the key; clear() empties the store; size reflects the number of entries.
- Cleanup removes expired keys only after sweepIntervalMs (size drops), and default options work (uses Date.now).
- Units - ClientAddress:
- fromRaw: ip string, socket.remoteAddress, and none (undefined).
- fromForwarded: quoted IPv6 with port, IPv4 with port, `For=` in uppercase, `unknown` or `_x` give undefined, a malformed element without for=, and a multi-element list with left versus right selection.
- fromXForwardedFor with true, with 1, and with 2 hops when the list is shorter than 2, plus whitespace trimming.
- normalize: IPv4, ::ffff mapping, zone stripping, IPv6 /56 masking (leading, middle and trailing `::` forms, and a full 8-group address), ipv6Subnet false, an invalid string gives undefined.
- resolve: trustProxy false ignores the headers; trustProxy true prefers Forwarded over XFF and falls back to raw when the headers are invalid.
- Units - RateLimitPolicy:
- validate throws TypeError for limit -1, 1.5, NaN and Infinity, for window 0 and Infinity, for an invalid algorithm, and for a name with a non-ASCII character or a control character; it accepts valid options.
- from(base, override) merges algorithm, name and keyGenerator.
- bucketKey format.
- DEFAULTS values are pinned.
- Units - RateLimitHeaders.apply:
- draft-11 gives exact strings `"default";q=5;w=60` and `"default";r=4;t=60`, with a name containing `"` and `\` escaped.
- draft-6 gives the RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset and RateLimit-Policy values.
- false gives no RateLimit headers.
- legacyHeaders adds the X-RateLimit-* headers.
- A rejected result adds Retry-After and t equal to Retry-After.
- A window under 1 second gives w=1.
- Units - RateLimiter:
- fixed-window: allows `limit` hits, rejects hit limit+1 with retryAfterMs = windowEnd - now, and resets in the next window.
- sliding-window: exact estimates. With W=60000, limit=10, 10 hits in window 0, then at 30s into window 1: estimate = 10*0.5 + 1 = 6, allowed, remaining 4.
- Sliding rejection: both Retry-After branches (count < limit with prev > 0, and count >= limit), plus the 1-second minimum.
- reset(key) clears the current and previous buckets.
- policyFor: undefined route gives the global policy; route with false gives null; a route object gives the cached instance (same object on the second call); a route without the extension gives the global policy.
- The constructor throws on invalid config.
- A custom store is used; when no store is given, a MemoryStore is created.
- test/rate-limit.test.ts - plugin end to end:
1. limit 2: two 200 responses carry RateLimit headers (r=1, then r=0). The third returns 429 with body `{ error: 'TOO_MANY_REQUESTS', code: 'RATE_LIMITED', message, details: { limit, windowMs, retryAfter } }` and a Retry-After header. Advancing the clock past the window gives 200 again.
2. Different client IPs get separate buckets.
3. A 404 path is counted and its response carries the headers.
4. A handler throw (500) and a schema failure (422, zod) still carry the headers.
5. Route `.rateLimit({ limit: 1, window })` keeps its own bucket separate from the global one, and `.rateLimit(false)` disables limiting with no headers.
6. skip, sync and async, gives no headers.
7. A custom keyGenerator (for example the `x-api-key` header) is used for keying, and when it returns undefined, a warning is logged and the request passes (spy on the logger warn method of app.logger.child, or use spyOn(console)).
8. A raw request with no address logs exactly one warning across two requests.
9. trustProxy: 1 with X-Forwarded-For keys by the forwarded IP.
10. A store that throws: with failOpen true the response is 200 and an error is logged; with failOpen false the response is 500 with code RATE_LIMIT_STORE_ERROR.
11. request.rateLimit is visible in the handler.
12. The handler reads `plugins.rateLimiter`, and its `reset` restores the quota.
13. Two apps with the default store do not share counts.
14. Invalid global config makes listen() reject with a TypeError.
15. `.rateLimit({ limit: -1 })` throws at definition time.

Silence the logger with a mock (spyOn(console,'error').mockImplementation) where errors are expected.
- test-d/rate-limit.test-d.ts (tstyche, pattern from test-d/multipart.test-d.ts):
- `app.use(rateLimitPlugin, { limit: 10, window: 1000 })` is assignable, and `{ limit: 'x' }` is rejected (expect(...).type.not.toBeCallableWith or @ts-expect-error).
- `new Method({path:'/a'}).rateLimit({ limit: 1, window: 1 }).handler(({ request }) => { expect(request.rateLimit).type.toBe<RateLimitResult | undefined>() })`.
- `.rateLimit(false)` is accepted.
- `new MemoryStore()` is assignable to RateLimitStore.
- RateLimiter.consume returns Promise<RateLimitResult>.
- RateLimitPolicy.DEFAULTS is assignable to RateLimitConfig.
- ClientAddress.resolve returns string | undefined.
- Coverage gate: `bun test --coverage test/rate-limit*.test.ts` must show 100.00 % Lines for every file under plugins/rate-limit/src.
- types/rateLimit.ts must be imported only through `import type` or `export type *`, so it never loads at runtime. bunfig.toml does not ignore plugins/rate-limit/src/types/**, and it must not be edited.
- The .d.ts file is ignored by the `**/*.d.ts` pattern.
- Every defensive branch needs a test (for example the `?? 0` for a missing previous bucket).
- Also run `bunx eslint plugins/rate-limit test/rate-limit*.test.ts test-d/rate-limit.test-d.ts` (2-space indent, no semicolons, single quotes), `bun run typecheck` filtered to rate-limit paths, and `bunx tstyche test-d/rate-limit.test-d.ts`.

### Último relatório de implementação/correção

All 20 round-2 issues are addressed. Checks run on the rate-limit paths only:
- `bun test test/rate-limit*.test.ts`: 86 pass, 0 fail.
- `bun test --coverage`: every file under plugins/rate-limit/src shows 100.00 in % Lines.
- eslint: exit 0.
- tstyche: 5 tests, 29 assertions pass.
- `bun run typecheck`: no rate-limit errors.

**MAJOR: limit bypass when the client disconnects**
- `handle()` now resolves the policy, then reads the default socket address synchronously before any await (including `skip`). It awaits `keyGenerator` only when the policy has one.
- A missing default key no longer passes silently.
  - If the raw request or its socket is destroyed (new `ClientAddress.isClosed`), the request is dropped with 499 `CLIENT_CLOSED_REQUEST`. This happens in every mode and the handler does not run.
  - Otherwise the new `onMissingKey` option applies: `'shared'` (the default) counts the request in the `RateLimiter.UNKNOWN_KEY` bucket, `'reject'` answers 400 `RATE_LIMIT_NO_KEY`, and `'allow'` lets it through.
  - `onMissingKey` is validated, frozen in `MISSING_KEY_MODES`, part of `DEFAULTS`, typed as `RateLimitMissingKeyMode`, and covered by tstyche.
- New tests:
  - A request built by the real `createNodeRequest`, whose `socket.remoteAddress` getter goes undefined (with `destroyed` true) during an async `skip`: 1×200 then 5×429, and handled === 1.
  - The destroyed-socket 499 in all three modes.
  - The shared, reject and allow paths.
- Behaviour change: a request with no address is now counted in a shared bucket by default, where before it passed. The old test was rewritten to match.

**Minor issues**
- **MemoryStore eviction:** `#evict(now)` drops the first expired entry among the oldest `MemoryStore.EVICTION_SCAN` (16) entries, and drops the oldest live entry only if none is found. Two new unit tests. The README now says eviction resets a live client's quota (fails open), says to size `maxKeys` above the number of active clients, and recommends Redis for public endpoints. This covers both duplicate issues. I did not add a logged warning, because the store has no logger.
- **Store count validation:** `RateLimiter.#checkCount` requires a safe integer, at least 1 from `increment` and at least 0 from `get`. Anything else throws a TypeError, which goes through the store-failure path and `failOpen`. There are unit tests for a string, NaN, 0, 1.5 and a negative `get`, and an integration test with a store returning '1'.
- **503 Retry-After:** the 503 now sends `Retry-After: 1` (`RateLimiter.UNAVAILABLE_RETRY_AFTER`). Asserted in both 503 tests.
- **Forwarded quoted-strings:** `fromForwarded` is now a small state machine that handles quoted-strings and backslash escapes. A unit test with `proto="a,b"` and trustProxy 2 now picks the correct hop.
- **Misleading warning for keyGenerator:** when a custom `keyGenerator` returns no key, the plugin now logs at debug level only. The address warning comes only from the default resolver.
- **NAT64:** `64:ff9b::/96` is now turned back into the embedded IPv4. The existing test expectation changed to `'1.2.3.4'`. The README documents that network-specific NAT64 prefixes such as `64:ff9b:1::/48` are still grouped by subnet.
- **README "Response-based options":** reworded to give the real reason. The hit is counted in `onRequest` and the store has no `decrement`. I did not implement `skipFailedRequests`.
- **Headers in onSend:** headers are now written by a new `RateLimiter.applyHeaders(request, response)` in an `.on('onSend')` hook. It skips results from another limiter and finds the policy through `#namespaces`. New test: a plugin registered before rate-limit whose `onSend` returns a fresh `AsterResponse` still gets `RateLimit` and `Retry-After` headers. Because `onSend` hooks run in registration order, the README and index docs say such plugins must be registered before rate-limit. The README also says that the core's 500 for a throwing `onSend` skips the remaining hooks, so that 500 has no rate-limit headers.
- **getIp cast:** removed. `fromSocket` now calls `request.getIp() || fromRaw(raw)`.
- **Double validation:** `RateLimitPolicy.from()` no longer validates. Its doc says it expects already-validated input. The unit test now pins that `from()` does not validate again.
- **503 label:** stays `HTTP_503` with a comment and a README note. This needs a core change (see coreRequests).
- **Default staggerWindows with reset:** new unit test at `now = 59_000`, which first asserts that the shifted window index differs from the aligned one. Also an integration test of `/reset` with `staggerWindows: true`.
- **ownerOf test:** renamed. It now has a positive case through `limiter.handle()`, plus checks that `applyHeaders` ignores a foreign limiter.
- **Concurrency:** `Promise.all` of 5 requests with limit 2, for both fixed-window and sliding-window. Result is two 200s and three 429s, and handled === 2.
- **Real adapter factories:** an integration test builds the request with `createNodeRequest` and asserts the key is `'4.4.4.4'`. There is also a Fastify-shaped test with `createFastifyRequest`.
- **reset(result) test:** now checks that the global counter is untouched (`r=99`), that a 4th `/login-ctx` call is still 200, and that `/strict` keeps its own counter (200, then 429).
- **% Funcs below 100:** I added a forced `new (ClientAddress as any)()` and a `new (RateLimitHeaders as any)()` and % Funcs did not change (94.74 and 75.00). The transpiled output has only the static methods plus the implicit constructor. The remaining entry is that implicit default constructor of the abstract static-only classes, which JSC never marks as run. I recorded this in a comment at the top of test/rate-limit-units.test.ts. `bun --coverage-reporter=lcov` wrote no file in this environment, so I could not check FNDA entries.

**Disagreement with the issue, with evidence**
The issue asks for a Fastify test asserting that the key follows `request.ip`, "matching the README". The adapter code has since changed: packages/request/src/adapters/fastify.ts now has `getIp: () => request.raw?.socket?.remoteAddress`. I tested the actual behaviour (the key is the socket address `4.4.4.5`, not `request.ip` `9.9.9.9`) and corrected the outdated README claim. The README now says Express's `trust proxy` and Fastify's `trustProxy` have no effect, and proxy trust is configured only through this plugin's `trustProxy`.

I touched only plugins/rate-limit/**, test/rate-limit*.test.ts and test-d/rate-limit.test-d.ts. I made no core or package changes and installed nothing.

### Pedidos de mudança no core (acumulados)

- @asterflow/request adapters (createNodeRequest, createExpressRequest, createFastifyRequest): capture socket.remoteAddress eagerly when the request object is built, so getIp() stays stable after the client disconnects. Today it is read lazily and becomes undefined once the socket closes (rate-limit bypass window during earlier plugins' async onRequest hooks).
- @asterflow/router: type `plugins` (the flattened plugin context, e.g. `plugins.rateLimiter: RateLimiter`) in the MethodHandler args (packages/router/src/types/method.ts). It is passed at runtime but untyped, so the README and tests need `args as unknown as { plugins: ... }`.
- An onFinish/onSend hook that runs for every outcome (404, 422, 500, short-circuit) with the final status, so skipSuccessfulRequests/skipFailedRequests can be built. Today onResponse runs only after a successful handler.
- Bun client IP: change packages/adapter/src/adapters/bun.ts:36 so it forwards the `server` argument of fetch(request, server) and exposes `server.requestIP(request)?.address`. Two possible shapes: add an optional `getIP(): string | undefined` to RequestAbstract (packages/request/src/types/request.ts:13) and implement it in all four request adapters (node: socket.remoteAddress; express and fastify: req.ip; bun: the requestIP result passed into createBunRequest), or attach the address to the AsterRequest. Until then, rate-limit on Bun needs trustProxy or a keyGenerator.
- Bun client IP: packages/adapter/src/adapters/bun.ts should forward the `server` argument of fetch(request, server) and expose server.requestIP(request)?.address, e.g. an optional getIP() on RequestAbstract implemented by all four request adapters (node: socket.remoteAddress, express/fastify: req.ip, bun: requestIP). Until then rate-limit on Bun needs trustProxy or keyGenerator (it passes requests through with one warning).
- Handler args type does not declare `plugins` (the flat plugin context passed at runtime in Asterflow.runHandler), so `plugins.rateLimiter` needs a cast in handlers.
- Handler args: type `plugins` (the derived plugin context, e.g. plugins.rateLimiter) in the route handler signature. Today it needs `as unknown as` casts.
- Keep AsterRequest.getIp() (packages/request, currently uncommitted work in progress) with the Bun adapter passing `server` so that getIp() returns server.requestIP(req).address. The rate-limit plugin keys by IP on Bun through it. Also document that the Fastify getIp() returns request.ip, which follows Fastify's own trustProxy.
- Optional: Router-level extensions so new Router(...).rateLimit(...) applies to all child routes (RouteExtensions exist only on Method today).
- Optional: a router-level extension so `new Router(...).rateLimit(...)` applies to every child route. Today RouteExtensions exist only on Method (packages/router/src/controllers/Method.ts:43).
- Optional: add `import('../plugins/rate-limit/src/index')` to test/imports.test.ts. That file is outside rate-limit's allowed paths.
- Optional: add import('../plugins/rate-limit/src/index') to test/imports.test.ts (outside allowed paths).
- Optional: an `onFinish` or `onSend` hook that runs for every outcome (404, 422, 500, short-circuit) and receives the final status, so skipSuccessfulRequests and skipFailedRequests can be built. Today onResponse runs only after a successful handler (core/src/controllers/Asterflow.ts:134-137).
- Unrelated pre-existing typecheck failure seen: test/core-asterflow.test.ts(257,64) TS2769, which stops the second typecheck step (core/tsconfig.build.json) from running.
- core handleSend: when an onSend hook throws, the 500 replacement skips the remaining onSend hooks, so headers that must be on every response (rate-limit, CORS) are lost. Consider running the remaining onSend hooks on the 500 (guarding against re-throw), or a dedicated 'always' header phase.

### Última rodada de revisão concluída: r2

#### review:rate-limit:tests:r2 — nota 8/10

I ran all the scoped checks and every one passes. `bun test test/rate-limit*.test.ts` gives 69 pass, 0 fail, 406 expects, and it was stable over 3 more runs. `bun test --coverage` shows 100.00 % Lines for every file under plugins/rate-limit/src (ClientAddress, MemoryStore, RateLimitHeaders, RateLimitPolicy, RateLimitRequestMixin, RateLimiter, rateLimitExtension, index). tstyche gives 5 tests and 26 assertions passing. eslint exits 0. `bun run typecheck` reports nothing in the rate-limit paths.

Each round-1 test finding is fixed:
- Handler short-circuit counter: test/rate-limit.test.ts:138-144 (asserts handled === 1).
- Throwing or rejecting skip/keyGenerator under both failOpen values, checking the log message and details: :252-280.
- Sliding-window plus draft-6/legacy 429 run end to end, checking that Retry-After, RateLimit-Reset and X-RateLimit-Reset agree and that the client is let back in: :397-415.
- Route-level keyGenerator end to end: :208-215. Unit test for an own keyGenerator: units:304-306.
- IPv6 /56 grouping: :154-160. Forwarded and XFF spoofing: :292-307.
- sliding-window get() failure with the log message and details: :331-343.
- Route-policy reset through the request mixin and through plugins.rateLimiter: :354-366.
- Type tests now cover callbacks, the store, `skip: true` rejection, the not-any request, and `.rateLimit` disappearing after `.handler()`: test-d:36-68.
- bucketKey collisions: units:328-336. MemoryStore validation, maxKeys and the incremental sweep: units:60-141. Frozen DEFAULTS: units:241-246. Policy name derivation and `w` omission: units:316-326, :357-362.

The tests are deterministic. Every limiter uses an injected clock (test/rate-limit.test.ts:26-27, units:394), MemoryStore creates no timers (MemoryStore.ts:8-15), and the Adapter's listen is a no-op (test/rate-limit.test.ts:36).

The score is not 10 because some behaviour is still unpinned:
- The default `staggerWindows: true` path is never combined with reset(). Both test helpers force false (test/rate-limit.test.ts:73, units:395). I checked it by hand and it works, but no test covers it.
- The ownerOf unit test (units:486-490) only asserts the undefined case, even though its name says it maps a result to its limiter.
- No test sends concurrent requests.
- The adapters' real getIp wiring is never exercised, because call() injects a synthetic base (test/rate-limit.test.ts:93-103).
- % Funcs stays below 100 (RateLimitHeaders 75.00, ClientAddress 94.12). This is acceptable, since the requirement is lines only.

- [minor] `test/rate-limit.test.ts:73` — `makeApp` forces `staggerWindows: false`, and so does the unit helper (test/rate-limit-units.test.ts:395). reset() and request.resetRateLimit() are therefore never tested with the DEFAULT config (staggerWindows: true, RateLimitPolicy.ts:32). In that mode reset() has to recompute the per-key offset (RateLimiter.ts:163 -> #window at :218). A regression that drops the offset in reset() would clear the wrong window index and the tests would still pass. It works today: I probed limit 1 at now=59_000 with a consume, a 429, reset(result), then allowed again.
  - **fix:** Add a unit test with makeLimiter({ limit: 1, window: 60_000, staggerWindows: true }) and clock.now = 59_000, where the window index differs from the unstaggered one. Sequence: consume -> allowed; consume -> refused; await limiter.reset(result); consume -> allowed. Optionally also an integration run of '/reset' with makeApp({ limit: 1, staggerWindows: true }) that asserts 200 three times.
- [minor] `test/rate-limit-units.test.ts:486` — The test is named 'ownerOf maps a result to its limiter' but only asserts that a result produced by consume() has no owner (toBeUndefined). The positive mapping (RateLimiter.ts:203 `#owners.set`) is only covered indirectly by the integration reset tests, and the behaviour that consume() deliberately does not register while handle() does is not documented by an assertion.
  - **fix:** Rename the test to describe both cases. Add a positive assertion: call limiter.handle({ request: makeRequest({ ip: '1.1.1.1' }), response: new AsterResponse(), logger: <stub with debug/warn/error> }), then expect(RateLimiter.ownerOf(request.rateLimit!)).toBe(limiter).
- [minor] `test/rate-limit.test.ts:138` — No test sends concurrent requests. Every call is awaited one at a time, so nothing shows that N parallel dispatches with limit L allow exactly L and refuse N-L. That is the property a counter must keep across async store boundaries: RateLimiter.consume awaits increment, then get for sliding windows.
  - **fix:** Add `const results = await Promise.all(Array.from({ length: 5 }, () => status(app, '/count')))` with makeApp({ limit: 2 }). Assert two 200s and three 429s (sorted) and handled === 2. Repeat with algorithm: 'sliding-window'.
- [minor] `test/rate-limit.test.ts:93` — `call()` always builds the request from a synthetic base whose getIp is injected by hand. The adapters' real getIp wiring (packages/request/src/adapters/node.ts:59 socket.remoteAddress, express.ts:22, fastify.ts:22 request.ip, bun.ts:55 server.requestIP) is never exercised through the plugin. The README claims at plugins/rate-limit/README.md:67 (Fastify trustProxy interaction, Express ignoring `trust proxy`, Bun requestIP) are therefore not pinned by any rate-limit test.
  - **fix:** Add at least one integration test that builds the request with the real Node adapter factory from packages/request/src/adapters/node.ts, using a fake IncomingMessage `{ socket: { remoteAddress: '4.4.4.4' }, headers: {}, method: 'GET', url: '/hello' }`, and assert request.rateLimit.key === '4.4.4.4'. Add one Fastify-shaped case (raw.ip differs from socket) that asserts the key follows request.ip, matching the README.
- [minor] `test/rate-limit.test.ts:363` — The plugins.rateLimiter.reset(result) test only asserts three 200s. Unlike the /login test (:359-360), it does not check that the global counter is left untouched, so a regression where reset(result) also or only clears the global bucket would only be half caught.
  - **fix:** After the loop, assert `expect(header(await call(app), 'RateLimit')).toBe('"default";r=99;t=60')`. Also assert that a 4th '/login-ctx' call is still 200 while a call to '/strict' is unaffected.
- [minor] `plugins/rate-limit/src/controllers/RateLimitHeaders.ts:13` — Coverage % Funcs is 75.00 for RateLimitHeaders.ts and 94.12 for ClientAddress.ts (% Lines is 100.00 for both, so the stated requirement is met). An uncovered function entry remains that no test explains.
  - **fix:** Optional: find the uncovered function with `bun test --coverage --coverage-reporter=lcov` (look for FNDA:0 entries for these files). Either cover it or note in the README or test file that the missing entry is the implicit class constructor of an abstract static-only class.

#### review:rate-limit:architecture-dx:r2 — nota 8/10

I checked every round-1 issue against the code and ran the scoped checks. `bun test --coverage test/rate-limit*.test.ts`: 69 pass, 0 fail, and every file under `plugins/rate-limit/src` shows 100.00 in % Lines. eslint on the scoped paths reports nothing. `bunx tstyche test-d/rate-limit.test-d.ts`: 5/5 tests, 26 assertions pass. `bun run typecheck`: the only failing file is `test/core-asterflow.test.ts`, which is not in this plugin's paths.

**Round-1 issues verified as fixed:**
- Proxy headers: only the configured `proxyHeader` is read, with no fallback to the other header (`ClientAddress.ts:18-27`). Covered by the `test/rate-limit.test.ts:292-301` injection test.
- MemoryStore: has `maxKeys`, eviction, an incremental sweep, and validated options (`MemoryStore.ts:27-37`, `:50-63`, `:87-104`).
- `skip` and `keyGenerator` run inside try/catch and follow `failOpen`, which now answers 503 (`RateLimiter.ts:177-184`, `:227-231`).
- Counter keys are escaped (`RateLimitPolicy.ts:148-155`).
- `w` is omitted when the window is not whole seconds (`RateLimitPolicy.ts:61`).
- Route policies get their own name (`RateLimitPolicy.ts:77`, `:88-94`).
- Windows are staggered per client (`RateLimiter.ts:217-221`).
- `reset(result)` finds the counter through a namespace map (`RateLimiter.ts:153-166`).
- Handlers get a typed `request.resetRateLimit()` from a per-app mixin, typed optional like the multipart mixin methods (`RateLimitRequestMixin.ts:10-17`, `asterflow.d.ts:12`).
- No `any`: `RateLimitRequest = AsterRequest<Runtime>` (`types/rateLimit.ts:18`), with a tstyche assertion that it is not `any`.
- Header options are frozen once per app, and the quoted name and window seconds are computed once per policy (`RateLimiter.ts:55`, `RateLimitPolicy.ts:59-61`).
- `resolveKey` is synchronous (`RateLimiter.ts:112`).
- `message`, `legacyHeaders` and `failOpen` are validated (`RateLimitPolicy.ts:132-135`).
- `DEFAULTS`, `ALGORITHMS` and `PROXY_HEADERS` are frozen (`RateLimitPolicy.ts:22`, `:37-38`).
- `Awaitable` is local, not exported (`types/rateLimit.ts:6`).
- New tests cover the handler counter on a 429, sliding-window with draft-6 headers, IPv6 /56 grouping, a route-level `keyGenerator`, and a failing `get()` in sliding-window mode.
- Static-only classes are now `abstract`.

**Framework conventions:** the plugin uses the Plugin builder with `.config`, `.mixin`, `.derive` and `.on('onRequest')` (`index.ts:23-32`). It mirrors multipart's index layout and its route-extension pattern (`rateLimitExtension.ts:6-10`). The 429 uses `errorBody` (`RateLimiter.ts:209`). The cached route entry is stable because core passes the reminist store record (`core/src/controllers/Asterflow.ts:146`).

**Why not 10:**
- The README describes a limitation that the core's new `onSend` hook has removed.
- Rate-limit headers are not attached through `onSend`, which `packages/plugin/README.md:70` names as the place for headers that must be on every response.
- There is a redundant structural cast on `getIp`.
- Policy validation runs twice.
- The 503 body's `error` label comes out as `HTTP_503`, which needs a core change.
- The README does not say what eviction does to existing counters.

- [minor] `plugins/rate-limit/README.md:155` — The 'Response-based options' limitation says 'plugins are not told the final status of every response'. That is no longer true: core now has an `onSend` hook that runs for every outgoing response (`packages/plugin/README.md:66`, `core/src/controllers/Asterflow.ts:180-195`). The statement is outdated and misleading.
  - **fix:** Reword it to give the real reason. `RateLimitStore` has no decrement, and the hit is counted before the handler runs, so `skipFailedRequests` would need `onSend` plus a `decrement`/`increment(key, ttl, -1)` on the store. Or implement it that way: add an optional `decrement?` to `RateLimitStore`, add it to `MemoryStore`, and add an `onSend` hook gated on a config flag.
- [minor] `plugins/rate-limit/src/controllers/RateLimiter.ts:205` — Headers are written in `onRequest` onto the shared response only. Any response that replaces it does not get them. That includes a later plugin's `onSend` that returns a new `AsterResponse`, and the 500 that core builds when an `onSend` hook throws (`Asterflow.ts:190`). The framework docs say `onSend` is the place for headers that must be on every response (`packages/plugin/README.md:70`).
  - **fix:** Keep `request.extend({ rateLimit: result })` in `onRequest`. Move `RateLimitHeaders.apply` into an `.on('onSend', ({ request, response }) => request.rateLimit && RateLimitHeaders.apply(response, request.rateLimit, policyOf(result), headerOptions))` hook. The 429 short-circuit still goes through `onSend`, so it gets the same headers. The policy can be looked up through the existing `#namespaces` map by `result.namespace`. Add a test with a second plugin whose `onSend` returns a fresh response and assert that the RateLimit header is present.
- [minor] `plugins/rate-limit/src/controllers/ClientAddress.ts:56` — `(request as { getIp?(): string | undefined }).getIp?.()` is a redundant structural cast. `AsterRequest` always defines `getIp(): string | undefined` (`packages/request/src/controllers/Request.ts:26`), which already does `this.base.getIp?.()`. The comment that hand-built requests lack it is wrong for this class, and the cast hides type changes in the core API.
  - **fix:** Call `const ip = request.getIp()` and remove the cast and the comment on line 55.
- [minor] `plugins/rate-limit/src/controllers/RateLimitPolicy.ts:80` — Validation runs twice. `validateConfig` calls `validate(config)` (line 118), and then `RateLimitPolicy.from(config)` (`RateLimiter.ts:54`) validates the same values again at line 80. Route options are validated in `rateLimitExtension.ts:8` and again in `from()` on the first request through `policyFor`. Only the merged `algorithm`, `name` and `keyGenerator` are new at that point, and they come from an already-validated base.
  - **fix:** Remove the `RateLimitPolicy.validate(options)` call in `from()`. Validation already happens at the two entry points: `validateConfig` for the global config and the extension for route options. If `from()` must stay safe as a public API, make the constructor path call validate only when it is called directly, or document that `from()` expects validated input.
- [minor] `plugins/rate-limit/src/controllers/RateLimiter.ts:230` — The 503 body comes out as `error: 'HTTP_503'` because `ERROR_LABELS` in `@asterflow/response` has no entry for 503 and there is no `serviceUnavailable()` helper (`Response.ts:109-117`). The test pins this label (`test/rate-limit.test.ts:274`). It is inconsistent with the canonical labels such as `TOO_MANY_REQUESTS`, and jwt has the same gap (`plugins/jwt/src/controllers/JWTError.ts:128`).
  - **fix:** coreRequest: add `503: 'SERVICE_UNAVAILABLE'` to `ERROR_LABELS` and a `serviceUnavailable(data)` helper on `AsterResponse`. After that, switch to `response.serviceUnavailable(errorBody(503, ...))` and update the test to expect 'SERVICE_UNAVAILABLE'.
- [minor] `plugins/rate-limit/src/controllers/MemoryStore.ts:60` — When `maxKeys` is reached, the oldest inserted entry is evicted even if it is still live and expired entries exist later in the Map, because TTLs differ between policies and sliding-window entries keep a 2x TTL. Eviction silently resets that client's counter, so the limit fails open under memory pressure. README.md:71 does not mention this.
  - **fix:** In `#evictOldest`, first try a bounded scan of the first few entries, e.g. 16, for one with `expiresAt <= now` and drop that. Only drop the head if none is found. Document in the README that evicting a key resets its quota, and that `maxKeys` should be sized above the expected number of active clients per window.

#### review:rate-limit:correctness-security:r2 — nota 7/10

I ran the scoped checks. `bun test --coverage test/rate-limit*.test.ts` passed 69/69, and every file under plugins/rate-limit/src shows 100.00 in % Lines. % Funcs is 94.12 for ClientAddress.ts and 75.00 for RateLimitHeaders.ts, which does not count against the lines requirement. eslint exited 0, tstyche passed 5/5 tests with 26 assertions, and `bun run typecheck` reported no rate-limit errors.

Round-1 fixes, checked against the code:
- Only the configured proxy header is read, with no cross-header fallback (ClientAddress.ts:19-27, test/rate-limit.test.ts:292).
- MemoryStore has maxKeys, eviction and an incremental sweep, and validates its options (MemoryStore.ts:26-43, 60, 87-104).
- Errors in skip and keyGenerator now go through try/catch and follow failOpen (RateLimiter.ts:177-184).
- bucketKey escapes its parts (RateLimitPolicy.ts:148-155).
- `w` is left out for windows that are not whole seconds (RateLimitPolicy.ts:61, RateLimitHeaders.ts:24).
- Route policies without a name get a derived one (RateLimitPolicy.ts:77, 88-94).
- A failure answers 503 (RateLimiter.ts:230).
- Windows are staggered per key (RateLimiter.ts:217-220).
- reset(result) works through a namespace, and a typed request.resetRateLimit mixin was added (RateLimiter.ts:153-166, RateLimitRequestMixin.ts:13-16).
- RateLimitRequest is now AsterRequest<Runtime> (types/rateLimit.ts:18), and Awaitable is no longer exported (types/rateLimit.ts:6).
- DEFAULTS and the option lists are frozen (RateLimitPolicy.ts:22, 37-38). message, legacyHeaders and failOpen are validated (RateLimitPolicy.ts:132-135).
- The header data is precomputed once per policy and per app (RateLimitPolicy.ts:59-61, RateLimiter.ts:55), and resolveKey is now synchronous (RateLimiter.ts:112).
- The requested tests were added: handler counter (test:138), sliding-window integration (test:397), IPv6 /56 (test:154), route keyGenerator (test:208), store get() failure (test:331), and type tests for callbacks, store and `.rateLimit` disappearing after `.handler` (test-d:33-67).

One confirmed security bypass remains. On Node, Express and Fastify the default key is read lazily from `socket.remoteAddress` (via `request.getIp()`, packages/request/src/adapters/node.ts:59 and express.ts:22, or ClientAddress.ts:56-68). That value becomes undefined once the client closes the connection. I checked this in plain Node: `remote after close: undefined destroyed true`, for both destroy() and end().

RateLimiter.handle resolves the key only after `await config.skip?.()` (RateLimiter.ts:178-181), and also after any earlier plugin's async onRequest. An undefined key lets the request through without counting it (RateLimiter.ts:186-194). I ran a probe against the real node:http adapter with limit 1 and an async skip that waits 20 ms, sending 10 requests that each disconnect right after being sent: `handled 10 of 10 (limit 1)`. With no delay the result was `handled 1 of 10`, so the limit holds only when nothing async runs first. The handler's side effects still run, so endpoints such as send-SMS, signup or write operations can be hit without limit.

The other issues are smaller: hardening and documentation gaps listed below.

- [major] `plugins/rate-limit/src/controllers/RateLimiter.ts:186` — Rate-limit bypass through client disconnect. The default key comes from socket.remoteAddress, read lazily via getIp()/raw.socket (ClientAddress.ts:56-68). Node returns undefined once the client closes the socket. The key is resolved after `await config.skip?.()` (line 178) and after earlier plugins' async onRequest hooks, and a missing key passes without limit (lines 186-194). I reproduced this on the real node:http adapter: limit 1, async skip with a 20 ms delay, 10 requests each disconnected right after sending, and 10 of 10 handlers ran. With no delay, 1 of 10 ran. The handler still runs (side effects), so endpoints such as send-SMS or signup can be hit without limit by anyone who sends the request and closes the connection. A missing key failing open is also against OWASP API4:2023 guidance.
  - **fix:** (1) In handle(), resolve the default socket address synchronously at the start, before any await, including skip. (2) When the default resolver returns no key, do not pass silently. If the raw socket is destroyed (`(request.raw as any)?.socket?.destroyed` or `raw.destroyed`), short-circuit with a response, because the client is gone. Otherwise count the request against a shared fallback bucket such as 'unknown', or add an option like `onMissingKey: 'allow' | 'shared' | 'reject'` that defaults to 'shared'. (3) Add a coreRequest asking createNodeRequest, createExpressRequest and createFastifyRequest to capture `socket.remoteAddress` eagerly when the request object is built, so that getIp() stays stable after the client disconnects. (4) Add a test: a raw object whose socket.remoteAddress getter returns undefined after a skip that awaits, plus `socket.destroyed = true`, and assert the request is not allowed through without counting.
- [minor] `plugins/rate-limit/src/controllers/MemoryStore.ts:60` — maxKeys eviction removes the oldest key even when its counter is still live. A client that can create many distinct keys (a botnet, rotating keys from a header-based keyGenerator, or ipv6Subnet: false) can flood the store and evict live counters, including a victim login bucket. Those counters then restart at 0, so the limit silently fails open. README.md:71 presents maxKeys only as memory protection.
  - **fix:** Before evicting, try to evict an expired entry first, for example by advancing the sweep cursor a few steps. Also document in README.md:71 that, once maxKeys is reached, the oldest live counters are dropped and the quota fails open, and recommend an external store such as Redis for public endpoints that expect many keys. Optionally log a warning the first time eviction happens.
- [minor] `plugins/rate-limit/src/controllers/RateLimiter.ts:124` — The count returned by a custom store is used without checking it. A store that returns a string, NaN or a negative number, such as a Redis client returning the INCR reply as a string, produces `RateLimit: ...;r=NaN` headers or wrong allow/deny decisions, instead of being treated as a store failure.
  - **fix:** After increment (and after get when using sliding-window), check `Number.isSafeInteger(count) && count >= 1` and `previous >= 0`. Otherwise throw a TypeError so the request goes through #fail and failOpen. Add a unit test with a store returning '1' or NaN.
- [minor] `plugins/rate-limit/src/controllers/RateLimiter.ts:230` — The fail-closed 503 is sent without Retry-After. RFC 9110 §10.2.3 and §15.6.4 allow it, and it is what clients use to back off. Without it, clients retry immediately while the store is down.
  - **fix:** Set `response.setHeader('Retry-After', '1')` (or a configurable value) before sending the 503, and assert it in test/rate-limit.test.ts:270 and :310.
- [minor] `plugins/rate-limit/src/controllers/ClientAddress.ts:33` — fromForwarded splits on ',' and ';' without handling quoted-strings. RFC 7239 §4 allows quoted-string values, which may contain ',' or ';'. A proxy-written element with a quoted extension such as `proto="a,b"` changes the element count, so pick() (counting from the right with trustProxy: n) selects the wrong hop.
  - **fix:** Tokenize with a small state machine that ignores separators inside double quotes (and honours backslash escapes), or reject the header and fall back to the socket when a quoted ',' or ';' is found. Add a unit test.
- [minor] `plugins/rate-limit/src/controllers/RateLimiter.ts:189` — When a custom keyGenerator deliberately returns undefined to exempt a request, which README.md:58 and types/rateLimit.ts:45 document, the plugin logs 'Unable to determine client address ... Set trustProxy'. That message is misleading in this case.
  - **fix:** Log the address warning only when the default resolver produced no key. When a custom keyGenerator returns no key, stay silent or emit a debug log.
- [minor] `plugins/rate-limit/src/controllers/ClientAddress.ts:86` — Only ::ffff:0:0/96 is turned back into IPv4. Clients behind NAT64 (64:ff9b::/96) are grouped by the /56 prefix, so every IPv4 client behind one NAT64 gateway shares a single bucket. The README does not mention this.
  - **fix:** Document it in the README Limitations section, or also extract the embedded IPv4 from 64:ff9b::/96 (RFC 6052).

## FIX round 1 (16/11)
- 503 fail-closed now uses `response.serviceUnavailable(...)` (error `SERVICE_UNAVAILABLE`); 499 asserts `CLIENT_CLOSED_REQUEST`. README/tests updated; 503-label coreRequest resolved and removed.
- Live-eviction tests pass `onLiveEviction` collectors (no warning leak); warning/README point to `ipv6Subnet`; integration test for `ipv6Subnet: 64`.
