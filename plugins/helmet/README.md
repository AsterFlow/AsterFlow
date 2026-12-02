<div align="center">

# @asterflow/helmet

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fhelmet&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/helmet?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Helmet-style security headers for AsterFlow - CSP (with per-response nonces), HSTS, `nosniff`, `X-Frame-Options`, Referrer-Policy, the cross-origin policies, Permissions-Policy and more - on every response, errors and 404s included.

## 📦 Installation

```bash
bun add asterflow@next @asterflow/helmet@next
```

Register the plugin on an AsterFlow app. With no options you get exactly the [helmet v8](https://github.com/helmetjs/helmet) defaults:

```ts
import { AsterFlow } from 'asterflow'
import { helmetPlugin } from '@asterflow/helmet'

const app = new AsterFlow()
  .use(helmetPlugin)
```

### ✨ Features

- **helmet v8 defaults** - the same 13 headers, with the same values, as `helmet()` in Express (see the table below). `Cross-Origin-Embedder-Policy` and `Permissions-Policy` are opt-in.
- **Every response** - headers are written when the response is serialized, so 200, 404, 422 and 500 responses get them. So do responses short-circuited by other plugins and the adapter's own 500. The headers do not depend on plugin order (see Notes for route overrides).
- **Precomputed** - every header value is validated and built once per app (and once per route override) on `listen()`. Per request the plugin only copies strings.
- **CSP builder** - directives in camelCase or kebab-case, `null` to drop a default, `useDefaults: false` to start from scratch, report-only mode, and a per-response **nonce** via `ContentSecurityPolicy.NONCE` + `response.cspNonce`.
- **Per-route policy** - `.helmet({...})` overrides the app config on one route and `.helmet(false)` turns the headers off there.
- **Handler wins** - a header the handler sets itself (e.g. its own `Content-Security-Policy`) is kept, as with helmet in Express, which runs before the handler. `X-Powered-By` is the exception: it is always removed, even when Express sets it on the raw response.
- **Fail fast** - invalid options throw on `listen()`. This includes unknown keys (with a hint for old helmet names like `hsts` or `frameguard`), unquoted CSP keywords (`self` instead of `'self'`), badly quoted tokens (`'self`, `'unknown'`, `"x"`), a hash whose length does not match its algorithm (`'sha256-abc'`), anything but `'self'`/`'none'`/scheme/host in `frame-ancestors`, quoted tokens or non-`allow-*` values in `sandbox`/`report-to`/`report-uri`, a value on `upgrade-insecure-requests`/`block-all-mixed-content`, `;`/`,`/CR/LF, non-ASCII characters or an empty source in a CSP value, `ALLOW-FROM`, an HSTS `maxAge` that is not a safe integer, and an HSTS `preload` that hstspreload.org would reject. Valid but useless setups, such as report-only with no `report-uri`/`report-to`, are logged once as warnings.

## ❓ How to Use

### Defaults

| Option | Header | Default |
| --- | --- | --- |
| `contentSecurityPolicy` | `Content-Security-Policy` | `default-src 'self';base-uri 'self';font-src 'self' https: data:;form-action 'self';frame-ancestors 'self';img-src 'self' data:;object-src 'none';script-src 'self';script-src-attr 'none';style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests` |
| `crossOriginOpenerPolicy` | `Cross-Origin-Opener-Policy` | `same-origin` |
| `crossOriginResourcePolicy` | `Cross-Origin-Resource-Policy` | `same-origin` |
| `crossOriginEmbedderPolicy` | `Cross-Origin-Embedder-Policy` | off (`true` = `require-corp`) |
| `originAgentCluster` | `Origin-Agent-Cluster` | `?1` |
| `referrerPolicy` | `Referrer-Policy` | `no-referrer` |
| `strictTransportSecurity` | `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` |
| `xContentTypeOptions` | `X-Content-Type-Options` | `nosniff` |
| `xDnsPrefetchControl` | `X-DNS-Prefetch-Control` | `off` |
| `xDownloadOptions` | `X-Download-Options` | `noopen` |
| `xFrameOptions` | `X-Frame-Options` | `SAMEORIGIN` |
| `xPermittedCrossDomainPolicies` | `X-Permitted-Cross-Domain-Policies` | `none` |
| `permissionsPolicy` | `Permissions-Policy` | off |
| `xPoweredBy` | `X-Powered-By` | removed |
| `xXssProtection` | `X-XSS-Protection` | `0` |

Every option takes `false` (turn the header off), `true` (the default above) or an object:

```ts
app.use(helmetPlugin, {
  strictTransportSecurity: { maxAge: 63072000, includeSubDomains: true, preload: true },
  xFrameOptions: { action: 'deny' },
  referrerPolicy: { policy: ['no-referrer', 'strict-origin-when-cross-origin'] },
  crossOriginResourcePolicy: { policy: 'same-site' },
  crossOriginEmbedderPolicy: { policy: 'credentialless' },
  xDnsPrefetchControl: { allow: false },
  xPermittedCrossDomainPolicies: { permittedPolicies: 'none' },
  permissionsPolicy: { camera: [], geolocation: ['self', 'https://maps.example.com'], fullscreen: '*' },
  xPoweredBy: true
})
// Permissions-Policy: camera=(), geolocation=(self "https://maps.example.com"), fullscreen=*
```

### Content-Security-Policy

Directives are merged one by one over the defaults: set a directive to replace it, or set it to `null` to drop it. Known directive names autocomplete in the editor; unknown (newer) ones are still accepted.

Each source must be visible ASCII (CSP3 §2.2; percent-encode or punycode URLs such as `https://xn--br-via.example`). A string such as `"'self' https:"` is split on spaces and each token is checked on its own. An empty source (`''`) is rejected: use an empty list (`sandbox: []`) for a directive with no sources, or `["'none'"]`.

```ts
app.use(helmetPlugin, {
  contentSecurityPolicy: {
    directives: {
      scriptSrc: ["'self'", 'https://cdn.example.com'],
      'connect-src': ["'self'", 'wss://example.com'],
      upgradeInsecureRequests: null
    },
    // useDefaults: false -> start from an empty policy (default-src is then required);
    //                       on a route it also ignores the app's reportOnly
    // reportOnly: true   -> Content-Security-Policy-Report-Only
  }
})
```

Bare tokens are only checked as keywords in source lists (`script-src`, `frame-ancestors`...): `reportTo: 'none'` names a reporting group called `none` and is sent as is. `sandbox` takes the HTML sandbox flags (`allow-scripts`, ...); an unknown `allow-*` flag is logged as a warning, not rejected, so newer flags still work.

On a route, `reportOnly` is inherited from the app unless the route sets it, or sets `useDefaults: false` (which ignores the app's policy entirely, so the route is enforced unless it says `reportOnly: true`).

`default-src` is always required. Use `ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC` only if you really mean to drop it. `ContentSecurityPolicy.getDefaultDirectives()` returns a fresh copy of the defaults.

#### Nonces

Put `ContentSecurityPolicy.NONCE` in `script-src` and/or `style-src` (or their `-elem`/`-attr` variants), then read `response.cspNonce` in the handler. `NONCE` is also accepted in `default-src`, but browsers only fall back to `default-src` when `script-src`/`style-src` are absent (CSP3 §6.8.1), and the defaults always set both: a warning is logged for each such directive that lacks `NONCE`. Each response gets its own 128-bit value from the CSPRNG, and it only goes into the header once it has been read. Routes that never read it reuse the precomputed header.

```ts
import { ContentSecurityPolicy, helmetPlugin } from '@asterflow/helmet'
import { Method } from '@asterflow/router'

app.use(helmetPlugin, {
  contentSecurityPolicy: { directives: { scriptSrc: ["'self'", ContentSecurityPolicy.NONCE] } }
})

export default new Method().type(Method.GET).handler(({ response }) => {
  const nonce = response.cspNonce! // same value for every read of this response
  return response
    .setHeader('Content-Type', 'text/html')
    .send(`<script nonce="${nonce}">boot()</script>`)
})
// Content-Security-Policy: ...;script-src 'self' 'nonce-3q2+7w...==';...
```

**Streamed bodies** - the headers are built when the response is serialized, before a `response.stream(...)` body is read. So with a streamed body the nonce is always generated and put in the header, even if `cspNonce` is first read inside the stream (e.g. in an async generator). For any other body, read `response.cspNonce` in the handler, before returning.

Do not hard-code a `'nonce-...'` source in the config: it would be the same on every response, which defeats the nonce (a warning is logged). Use `ContentSecurityPolicy.NONCE`.

`cspNonce` is `undefined` unless the response's policy (the route's, else the app's) has a CSP that uses `NONCE`: an app without the plugin, `contentSecurityPolicy: false`, a route with `.helmet(false)` and a policy without `NONCE` all give `undefined`.

If the nonce is never read, the header is sent without it, and it stays at least as strict as with it: `NONCE` is dropped (a directive whose only source is `NONCE` is sent with no sources, e.g. `script-src`, which blocks every script), and so is `'unsafe-inline'` in any directive that lists `NONCE`. With a nonce, CSP2+ browsers ignore `'unsafe-inline'` (CSP3 §6.7.3.3), so keeping it only as a fallback for CSP1 browsers would make the nonce-less responses weaker; dropping it keeps both variants equivalent.

### Per route

```ts
import { Method } from '@asterflow/router'

// routes/webhook.ts - with @asterflow/fs the path comes from the file name.
// No security headers at all on this route (X-Powered-By is not removed either).
export default new Method().type(Method.POST)
  .helmet(false)
  .handler(({ response }) => response.success({ ok: true }))

// routes/embed.ts
// Override the app config: a header object replaces that header's options,
// `true` restores its default, CSP directives are merged over the app's.
export default new Method().type(Method.GET)
  .helmet({
    xFrameOptions: false,
    contentSecurityPolicy: { directives: { frameAncestors: ['https://partner.example.com'] } }
  })
  .handler(({ response }) => response.success({ ok: true }))
```

An option set to `undefined` keeps its default in `app.use(helmetPlugin, {...})` and the app's value in `.helmet({...})`.

`.helmet()` takes `false` or an options object; anything else (e.g. `.helmet(true)` from untyped JS) throws when the route is defined. Invalid options on a route registered before `listen()` make `listen()` fail. On a route added later, the error is logged once and the app policy is used, so the headers are still sent.

### Exports

- `helmetPlugin` (also the default export).
- `ContentSecurityPolicy`: the directive builder, `NONCE`, `DANGEROUSLY_DISABLE_DEFAULT_SRC` and `getDefaultDirectives()`.
- `HelmetHeaders`: one static compiler per header, plus `HelmetHeaders.DEFAULTS`.
- `HelmetPolicy`: `HelmetPolicy.for(appOptions, routeOptions?)` and `policy.apply(headers, nonce?)`. Use these to apply the same headers outside AsterFlow, e.g. on a raw `Headers` object. `HelmetPolicy.for` caches the result by options object: treat the options as immutable, or use `new HelmetPolicy(options)` for an uncached build.
- The option types: `HelmetOptions`, `HelmetRouteOptions`, `CspDirectives` and the rest.

### Notes

- **Ordering** - the headers do not depend on plugin order. A route override, however, is bound in this plugin's `onRequest`. If a plugin registered **before** helmet short-circuits the request (a CORS preflight, a rate-limit 429...), that response gets the app policy, not the route's. **Register `helmetPlugin` first** if route overrides (e.g. a stricter `frame-ancestors 'none'`) must apply to every response of that route.
- **Responses outside the app** - only responses built by the app get the headers, i.e. instances of its own `AsterResponse` class with the mixins. A plain `new AsterResponse()` returned by user code is not covered.
- **Registering twice** - `app.use(helmetPlugin)` twice in the same app throws `MixinConflictError` on `listen()`.
- **Adapter last-resort 500** - when sending an error response itself fails, the adapter falls back to a bare `new Response(null, { status: 500 })` (Bun and Fastify adapters). That response is not an `AsterResponse`, so it carries no security headers. Every other 500 (handler errors, hook errors) does.
- **HSTS over HTTP** - the header is sent on every response, as helmet v8 does. RFC 6797 §7.2 says an HSTS host must not send it over non-secure transport; browsers ignore it there (§8.1), so this is harmless but not strictly conforming. Terminate TLS in front of the app (or set `strictTransportSecurity: false` on plain-HTTP deployments).

## 🔗 Related Packages

- [asterflow](https://www.npmjs.com/package/asterflow) - the core; `app.use(helmetPlugin)` installs the plugin per app
- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built with `Plugin.create()` and a per-app `Mixin` on `AsterResponse`
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - the headers are written when `AsterResponse` is serialized; adds `response.cspNonce`
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.helmet(...)` to `Method` via declaration merging
- [@asterflow/cors](https://www.npmjs.com/package/@asterflow/cors) - pairs well with helmet; `Cross-Origin-Resource-Policy` only affects `no-cors` loads and does not interfere with CORS

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
