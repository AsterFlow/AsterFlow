<div align="center">

# @asterflow/cors

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fcors&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/cors?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Spec-compliant CORS (Fetch Standard) for AsterFlow: origin allowlists, credentials, preflight handling, per-route overrides and `Vary: Origin` on every response - errors and 404s included.

## 📦 Installation

```bash
bun add asterflow@next @asterflow/cors@next
```

Register the plugin on an AsterFlow app - **before** plugins that reject requests (auth, rate-limit), because a preflight never carries credentials:

```ts
import { AsterFlow } from 'asterflow'
import { corsPlugin } from '@asterflow/cors'

const app = new AsterFlow()
  .use(corsPlugin, {
    origin: ['https://app.example.com', /^https:\/\/(?:[a-z0-9-]+\.)?example\.com$/],
    credentials: true,
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600
  })
```

### ✨ Features

- **Origin matching** - `'*'`, `true` (reflect any), a serialized origin, a `RegExp`, a mixed list, or a (possibly async) function `(origin, request) => boolean`. Strings are normalized (`'https://App.Example.com:443/'` matches `https://app.example.com`), `RegExp`s lose their `g`/`y` flags, and a matcher that throws or exceeds `matcherTimeoutMs` denies the origin (and is logged) instead of answering 500 or hanging. A malformed `Origin` (empty, a comma-joined list of duplicated headers, with a path, userinfo, query, fragment or non-visible-ASCII characters) is always denied.
- **Credentials done right** - `credentials: true` with origin `'*'` throws on `listen()`: list the allowed origins, or pass `origin: true` to explicitly opt into reflecting every origin (logged as a warning). `Access-Control-Allow-Origin` is never `*` with `Access-Control-Allow-Credentials: true`. `*` in `methods`/`allowedHeaders` reflects the requested values and `*` in `exposedHeaders` is dropped, because the spec only treats `*` as a wildcard without credentials.
- **Preflight** - `OPTIONS` + `Origin` + `Access-Control-Request-Method` is answered with `204` (or `optionsSuccessStatus: 200`) with no body and no `Content-Type` (undici rejects a body on a 204) before route lookup, so it works even for paths without an `OPTIONS` route. `preflightContinue: true` hands it to your own `OPTIONS` route instead.
- **Methods** - only the methods the Fetch standard normalizes (`DELETE`, `GET`, `HEAD`, `OPTIONS`, `POST`, `PUT`) are uppercased; any other method (e.g. `patch` vs `PATCH`) is compared by browsers case-sensitively, so it is kept exactly as configured.
- **Header hygiene** - `Access-Control-Request-Headers` is sanitized (valid tokens only, lowercased, deduped) before being reflected; `Authorization` is listed explicitly next to `*`, which never covers it.
- **Every response** - CORS headers and `Vary: Origin` are added to 200, 404, 422 and 500 responses, to responses short-circuited by other plugins, and to the adapter's own 500. An existing `Vary` is merged (case-insensitive, deduped, `*` wins), never overwritten.
- **Per-route policy** - `.cors({...})` overrides the global options on one route and `.cors(false)` disables CORS there. A preflight uses the policy of the route the browser is about to call.
- **Fail fast** - unknown options (`origins` instead of `origin`) and invalid ones (an origin with a path or fragment, a negative `maxAge`, a non-boolean flag, an `optionsSuccessStatus` other than 200/204, `'*'` with credentials...) throw on `listen()`; risky but valid ones (`origin: true` with credentials, an allowed `null` origin, a `RegExp` that is unanchored, has a top-level `|` or an unescaped `.`) are logged once as warnings. Write patterns as `^(?:...)$` with escaped dots.
- **Private Network Access** - `allowPrivateNetwork: true` answers `Access-Control-Request-Private-Network` preflights.

## ❓ How to Use

| Option | Default | Description |
| --- | --- | --- |
| `origin` | `'*'` | `'*'`, `true`, `string`, `RegExp`, `(string \| RegExp)[]` or `(origin, request) => boolean \| PromiseLike<boolean>` (any thenable) |
| `credentials` | `false` | Sends `Access-Control-Allow-Credentials: true` |
| `methods` | `['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE']` | `Access-Control-Allow-Methods` (`['*']` allows any) |
| `allowedHeaders` | reflect the request | `Access-Control-Allow-Headers` |
| `exposedHeaders` | `[]` | `Access-Control-Expose-Headers` |
| `maxAge` | omitted | `Access-Control-Max-Age`, in seconds (`0` disables preflight caching) |
| `preflightContinue` | `false` | Let an `OPTIONS` route answer the preflight |
| `optionsSuccessStatus` | `204` | Status of the preflight answered by the plugin (`200` or `204`) |
| `allowPrivateNetwork` | `false` | Answer Private Network Access preflights |
| `matcherTimeoutMs` | `5000` | Max time for an async origin function; a timeout denies the origin |

With `credentials: true`, `origin` cannot be `'*'` (it throws); use an allowlist or `origin: true`.

Override or disable CORS on a single route with `.cors(...)` (with `@asterflow/fs` the path comes from the file, e.g. `routes/public.ts`):

```ts
// routes/public.ts
import { Method } from '@asterflow/router'

export default new Method()
  .type(Method.GET)
  .cors({ origin: '*', credentials: false })
  .handler(({ response }) => response.success({ ok: true }))
```

```ts
// routes/internal.ts
import { Method } from '@asterflow/router'

export default new Method()
  .type(Method.GET)
  .cors(false)
  .handler(({ response }) => response.success({ ok: true }))
```

Without `@asterflow/fs`, give the path in the constructor and register the route with `app.controller(...)`:

```ts
app.controller(new Method({ path: '/public' })
  .type(Method.GET)
  .cors({ origin: '*' })
  .handler(({ response }) => response.success({ ok: true })))
```

A disallowed origin is not rejected with `403`: the response simply carries no `Access-Control-Allow-*` headers (only `Vary`), and the browser blocks it - the server never reveals its allowlist.

### Behavior notes

- **Plugin headers are authoritative.** On a route with an active policy, every `Access-Control-*` header set by the handler (any case) is always removed and only the headers the plugin computes for that request are sent; a denied origin therefore never leaks a handler-set `Access-Control-Allow-Origin` or `Access-Control-Allow-Credentials`. `Vary` is merged, not replaced. To manage `Access-Control-*` yourself on a route, use `.cors(false)`.
- **Matcher failures.** A throwing or timed-out origin matcher denies the origin; the error is logged at most once per minute per policy, with a `Suppressed` count of the failures skipped since the previous log.
- **`.cors(false)` and preflights.** The plugin does not answer a preflight for a route with `.cors(false)`: it falls through to your `OPTIONS` route or a 404. A preflight for a path (or requested method) with no route uses the global policy and gets `204`.
- **`undefined` options.** An option set to `undefined` keeps the default in `app.use(corsPlugin, {...})` and the global value in `.cors({...})`. An invalid `.cors()` on a route registered after `listen()` is logged once and the route denies every origin.
- **Every outgoing response.** Headers are written by an `onSend` hook registered with `{ final: true }`, so they run last over the response actually sent: route responses, 404/422/500 from the core, short-circuits from other plugins' `onRequest`, the 500 that replaces another plugin's throwing `onSend`, and the adapter's fallback 500.
- **Null-body statuses.** A `204`/`205`/`304` (including the plugin's preflight) is sent with no body and no default `Content-Type` by core serialization. A `200` preflight (`optionsSuccessStatus: 200`) has an empty body.
- **Routing.** The policy for a request (or, on a preflight, for the requested method) uses the core's `app.routes.find`, including the `HEAD` to `GET` and `'all'` route fallbacks.

`CorsPolicy` is exported for direct use (e.g. in custom middlewares or tests):

```ts
import { CorsPolicy } from '@asterflow/cors'

const policy = CorsPolicy.for({ ...CorsPolicy.DEFAULTS, origin: 'https://a.test' })
const headers = await policy.headers(request, app.logger) // preflight or actual-request headers (logger: optional CorsLogger)
const allowed = await policy.allowOrigin(request) // '*', the request Origin, or null
const info = CorsPolicy.inspect(request)       // frozen { request, headers, preflight, routeMethod }
const same = await policy.headers(info)        // reuses the inspection; Origin and matcher request come from the same object
CorsPolicy.applyTo(response, headers)         // replaces any Access-Control-* already set, merges Vary
```

## 🔗 Related Packages

- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()` (`onRequest` + final `onSend` hooks)
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.cors(...)` to `Method` via declaration merging
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - the preflight and header merging work on `AsterResponse`

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
