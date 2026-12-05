<div align="center">

# @asterflow/rate-limit

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Frate-limit&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/rate-limit?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Limits how many requests each client can make per time window. It supports fixed or sliding windows, keys clients by IP or by any key you choose, uses a store you can swap out, and sends the standard `RateLimit` headers.

## 📦 Installation

```bash
bun add asterflow@next @asterflow/rate-limit@next
```

Register the plugin on an AsterFlow app:

```ts
import { AsterFlow } from 'asterflow'
import { rateLimitPlugin } from '@asterflow/rate-limit'

const app = new AsterFlow()
  .use(rateLimitPlugin, { limit: 100, window: 60_000 })
```

### ✨ Features

- **Two algorithms**: `fixed-window` (the default) and `sliding-window`. The sliding window is the weighted two-window counter that Cloudflare uses, so a burst at a window boundary cannot double the quota.
- **Per-client keys**: the default key is the client IP. IPv4-mapped (`::ffff:0:0/96`) and NAT64 (`64:ff9b::/96`, RFC 6052) addresses become the embedded IPv4, and other IPv6 addresses are grouped by `/56` prefix. You can pass a `keyGenerator` to key by API key, user id or anything else.
- **Proxy aware, safely**: a proxy header is read only when `trustProxy` is set, and only the one named by `proxyHeader` (`X-Forwarded-For` by default, or `Forwarded` from RFC 7239). The other header is ignored, because a proxy that only appends `X-Forwarded-For` passes a client-supplied `Forwarded` through unchanged. Set `trustProxy` to the number of proxies you trust, so the plugin picks the entry your outermost proxy wrote. The hop is chosen by [`proxy-addr`](https://github.com/jshttp/proxy-addr) and `Forwarded` is parsed by [`forwarded-parse`](https://github.com/lpinca/forwarded-parse), so a malformed `Forwarded` (an unquoted port, for example) is ignored as a whole. If the entry is missing or is not an IP, the plugin uses the socket address; it never falls back to the other header. Addresses are canonicalized with [`ipaddr.js`](https://github.com/whitequark/ipaddr.js).
- **Standard headers**: `draft-11` sends `RateLimit-Policy` and `RateLimit` (IETF draft-ietf-httpapi-ratelimit-headers-11). `draft-6` sends `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` and `RateLimit-Policy`. The legacy `X-RateLimit-*` headers are opt-in. A rejected request always gets `Retry-After`. The headers are written in an `onSend` hook, so they are on the response that is actually sent: 404, 422, 500 and the 429 included.
- **Per-route policies**: `.rateLimit({ limit, window })` gives one route its own policy and counter, and `.rateLimit(false)` turns limiting off for that route.
- **Swappable store**: a `RateLimitStore` only needs `increment(key, ttlMs)`, `get(key)` and `reset(key)`. Redis can implement it with `INCR` and `PEXPIRE ... NX`. The built-in `MemoryStore` is created once per app and keeps its counters in [`lru-cache`](https://github.com/isaacs/node-lru-cache), which drops each one when its window ends and caps the size with `maxKeys`. A count that is not an integer (for example a Redis reply passed through as a string) is treated as a store failure.
- **Staggered windows**: by default each client's window is shifted by a hash of its key, so quotas do not all reset at the same instant and clients that honour `Retry-After` do not retry together.
- **Standardized errors**: a request over the limit gets `429` with the same `{ error, code, message, details }` body as the rest of the framework.

## ❓ How to Use

### Options

| Option | Default | Description |
| --- | --- | --- |
| `limit` | `60` | Requests allowed per window. `0` rejects every request. |
| `window` | `60_000` | Window length in milliseconds. |
| `algorithm` | `'fixed-window'` | `'fixed-window'` or `'sliding-window'`. |
| `name` | `'default'` | Policy name sent in the `draft-11` headers. It must be printable ASCII. |
| `headers` | `'draft-11'` | `'draft-11'`, `'draft-6'`, or `false` to send none. `Retry-After` is still sent on a 429. |
| `legacyHeaders` | `false` | Also send `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`. |
| `trustProxy` | `false` | `true` trusts the leftmost proxy entry, which the client can fake. A number `n` trusts the last `n` proxy hops. |
| `proxyHeader` | `'x-forwarded-for'` | `'x-forwarded-for'` or `'forwarded'`. It must match the header your proxy writes; the other one is never read. |
| `ipv6Subnet` | `56` | Prefix length used to group IPv6 clients. `false` uses the full address. |
| `staggerWindows` | `true` | Shift each client's window by a stable hash of its key. `false` aligns every window to the clock, so all quotas reset at the same instant. |
| `keyGenerator` | client IP | `(request) => string \| undefined`, sync or async. |
| `skip` | — | `(request, route?) => boolean`, sync or async. When it returns `true`, the request is not counted and gets no headers. |
| `store` | `new MemoryStore()` per app | Any `RateLimitStore`. Share one instance to share counters between apps or processes. |
| `message` | `'Too many requests, please try again later.'` | The `message` in the 429 body. |
| `failOpen` | `true` | If the store, `skip` or `keyGenerator` throws, `true` logs the error and lets the request through; `false` answers `503` with `Retry-After: 1` and code `RATE_LIMIT_STORE_ERROR` (store) or `RATE_LIMIT_KEY_ERROR` (`skip`/`keyGenerator`). |
| `onMissingKey` | `'shared'` | What to do when the default key resolver finds no client address. `'shared'` counts all such requests in one common bucket, `'reject'` answers `400` with code `RATE_LIMIT_NO_KEY`, and `'allow'` lets them through uncounted. It does not apply when your own `keyGenerator` returns no key; that is treated as a deliberate exemption. |
| `clock` | `Date.now` | Time source in milliseconds, so tests can control time. |

An option set to `undefined` keeps its default, so conditional configs such as `{ limit: env.VALUE }` are safe. An invalid or unknown option (`max`, `windowMs`) throws a `TypeError` when `app.listen()` runs, so a misconfigured app fails at startup, not on its first request.

The client address comes from the adapter's `request.getIp()`, then from the raw request's `socket.remoteAddress`. On Node, `getIp()` is that socket address: configure proxy trust with this plugin's `trustProxy` only. On Bun it is `server.requestIP()`.

The plugin reads the address at the start of its `onRequest` hook, before any `await` (including `skip`), because Node clears `socket.remoteAddress` once the client closes the connection. If the socket is already closed when the hook runs, the request is dropped with a `499` that the client never receives, so the handler does not run uncounted.

The `w` parameter of `RateLimit-Policy` is a whole number of seconds. When `window` is not a multiple of `1000` ms, `w` is left out rather than rounded.

`MemoryStore` accepts `{ maxKeys = 100_000, clock, onLiveEviction }`. When it holds `maxKeys` keys, it first drops an expired key among the 16 least recent; if there is none, it drops the least recent key even though that counter is still live. That client's quota then starts again from zero, so the limit **fails open** for it. This keeps clients that rotate keys (botnets, IPv6 addresses with `ipv6Subnet: false`, or a header-based `keyGenerator`) from growing memory without bound, but a flood of new keys can also reset live counters, including a victim's login bucket. Set `maxKeys` above the number of clients you expect to be active in one window, and on public endpoints that expect many keys use an external store such as Redis. Every live eviction calls `onLiveEviction(key)`; without it, the store emits a single `process.emitWarning` (code `ASTERFLOW_RATE_LIMIT_LIVE_EVICTION`) so the operator knows `maxKeys` is too small. Against IPv6 key rotation, keep `ipv6Subnet` enabled (default `56`, or `64`) instead of `false`: every address in one prefix then shares a single counter, so a client cannot mint new keys by rotating addresses inside its allocation.

### Per-route policies

Call `.rateLimit(...)` before `.handler(...)`. With `@asterflow/fs` the route declares no path (it comes from the file, e.g. `routes/login.ts`). Without fs, see [Without @asterflow/fs](#without-asterflowfs) below. No `.openapi()` call is needed: with `@asterflow/openapi` on the instance every route is documented automatically.

```ts
// routes/login.ts
import { Method } from '@asterflow/router'

export default new Method()
  .type(Method.POST)
  .rateLimit({ limit: 5, window: 60_000, algorithm: 'sliding-window' })
  .handler(({ request, response }) => response.success({
    message: 'Logged in',
    data: { remaining: request.rateLimit?.remaining }
  }))
```

```ts
// routes/health.ts (a separate file)
import { Method } from '@asterflow/router'

export default new Method()
  .type(Method.GET)
  .rateLimit(false)
  .handler(({ response }) => response.success({ ok: true }))
```

A route policy **replaces** the global one; the two limits do not add up. The route gets its own counter, so its requests do not use up the global quota. `algorithm` and `keyGenerator` that the route leaves out are taken from the global config. Without a `name`, the route policy is named after the global name and the route (for example `"default:post:/login"`), so two different policies never share a name in the headers. Invalid or unknown route options throw when the route is defined. A route with `.rateLimit({...})` in an app without `rateLimitPlugin` makes `listen()` fail, because nothing would limit it.

Requests to unknown paths are limited by the global policy too, so the plugin also slows down 404 scans.

#### Without @asterflow/fs

The builder has no public `.path()`, so without fs the path goes in the `Method` options, and you register the route on the instance with `app.controller(...)`. A route that has no path and is not mounted by fs is skipped at registration with a warning.

```ts
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'
import { rateLimitPlugin } from '@asterflow/rate-limit'

const login = new Method({ path: '/login' })
  .type(Method.POST)
  .rateLimit({ limit: 5, window: 60_000 })
  .handler(({ response }) => response.success({ message: 'Logged in' }))

const app = new AsterFlow().use(rateLimitPlugin).controller(login)
```

### Inside the handler

`request.rateLimit` holds the result for the current request: `key`, `policy`, `namespace`, `limit`, `remaining`, `count`, `resetMs`, `retryAfterMs` and `allowed`. To clear the client's quota, for example after a successful login, call `request.resetRateLimit()`. It clears the counter of the policy that limited this request, so on a route with `.rateLimit({...})` it clears that route's counter, not the global one:

```ts
// routes/login.ts
import { Method } from '@asterflow/router'

export default new Method()
  .type(Method.POST)
  .rateLimit({ limit: 5, window: 60_000 })
  .handler(async ({ request, response }) => {
    // ...check the credentials...
    await request.resetRateLimit?.()
    return response.success({ message: 'Logged in' })
  })
```

`resetRateLimit` is optional in the types: if the plugin is not registered (or the request was created before `listen()`), `request.resetRateLimit?.()` does nothing because the method does not exist. When it exists it behaves like `await RateLimiter.reset(request)`: it throws when `request.rateLimit` is present but did not come from a limiter, and does nothing when there is no result.

With `algorithm: 'sliding-window'`, `resetMs` (the `t` in the `RateLimit` header) on an allowed request counts until the end of the *next* window, because the current hits still weigh on it; that is when the quota is fully back.

| Status | When | `code` |
| --- | --- | --- |
| `429` | Over the limit | `RATE_LIMITED` |
| `503` | Store/`skip`/`keyGenerator` failed with `failOpen: false` (`error: 'SERVICE_UNAVAILABLE'`) | `RATE_LIMIT_STORE_ERROR` / `RATE_LIMIT_KEY_ERROR` |
| `499` | Client closed the socket before its address was read (never delivered; `error: 'CLIENT_CLOSED_REQUEST'`) | `CLIENT_CLOSED_REQUEST` |
| `400` | No address and `onMissingKey: 'reject'` | `RATE_LIMIT_NO_KEY` |

The method is optional in the types (`?.`) because it is added by a per-app mixin, so it only exists on requests of an app that uses the plugin.

Prefer the typed options: `request.resetRateLimit?.()` or `await RateLimiter.reset(request)` (both throw if `request.rateLimit` did not come from a limiter).

To reset by a raw key, outside a request for example, use the limiter in the plugin context (`reset(key, policy?)` defaults to the global policy):

```ts
await app.plugin(rateLimitPlugin)?.rateLimiter.reset('203.0.113.7')
```

### Rejected requests

```http
HTTP/1.1 429 Too Many Requests
RateLimit-Policy: "default";q=100;w=60
RateLimit: "default";r=0;t=17
Retry-After: 17
```

```json
{
  "error": "TOO_MANY_REQUESTS",
  "code": "RATE_LIMITED",
  "message": "Too many requests, please try again later.",
  "details": { "limit": 100, "windowMs": 60000, "retryAfter": 17 }
}
```

Every request counts, including rejected ones, so a client that keeps retrying stays blocked. The header values are hints for the client, not a guarantee.

### Plugin order

Plugins run their `onRequest` hooks in the order they were registered:

```ts
new AsterFlow()
  .use(corsPlugin)        // CORS preflight requests do not use quota
  .use(rateLimitPlugin)   // reject before any body is parsed
  .use(multipartPlugin)
```

The rate-limit headers are added by a final `onSend` hook, which runs after the `onSend` hooks of every other plugin. They are on the response that is sent even when another plugin replaced it or its hook failed with a 500, in any registration order.

You can also skip preflight requests explicitly: `skip: (request) => request.getMethod() === 'OPTIONS'`.

### Limitations

- **No client address**: if the adapter's `getIp()` and the raw request give no address (for example a request built by hand, or an adapter version that does not pass Bun's `server` through), requests follow `onMissingKey`. With the default `'shared'`, they all share one bucket, so they are limited together. Set `trustProxy` behind a proxy or pass a `keyGenerator` to give each client its own bucket. The plugin logs one warning per app.
- **Client disconnects before the hook**: the adapters read `socket.remoteAddress` lazily. If an earlier plugin's async `onRequest` runs long enough for the client to close the socket, the address is gone when this plugin runs. In that case the request is dropped with a `499` (see above), never let through. Registering the plugin early keeps this window small.
- **NAT64**: only the well-known prefix `64:ff9b::/96` is turned back into IPv4. Clients behind a network-specific NAT64 prefix (for example `64:ff9b:1::/48`) are grouped by the `ipv6Subnet` prefix, so they share one bucket per gateway.
- **Response-based options**: options such as `skipFailedRequests` and `skipSuccessfulRequests` are not supported. The hit is counted in `onRequest`, before the handler runs, and `RateLimitStore` has no `decrement`. Supporting them would need an `onSend` hook that reads the final status plus a `decrement` on every store.

## 🔗 Related Packages

- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()`
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.rateLimit(...)` to `Method` through declaration merging
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - adds `request.rateLimit` through `.extend()`
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - sends the `429` with the standard error body; the headers are set on the final response in `onSend`

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
