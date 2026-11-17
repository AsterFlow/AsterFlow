<div align="center">

# @asterflow/csrf

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fcsrf&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/csrf?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Blocks cross-site request forgery on unsafe methods (`POST`, `PUT`, `PATCH`, `DELETE`) with signed tokens, Fetch Metadata and `Origin` checks, following the [OWASP CSRF Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).

## 📦 Installation

```bash
bun install @asterflow/csrf
```

Register the plugin on an AsterFlow app:

```ts
import { AsterFlow } from 'asterflow'
import { csrfPlugin } from '@asterflow/csrf'

const app = new AsterFlow()
  .use(csrfPlugin, {
    secrets: process.env.CSRF_SECRET!,
    sessionId: (request) => request.getHeaders()['x-session-id'],
    selfOrigin: 'https://app.example.com'
  })
```

### ✨ Features

- **Signed double-submit cookie** (default) - the token is an HMAC-signed value (signed with `CookieSigner` from `@asterflow/cookie`) stored in a `__Host-csrf` cookie (`Secure`, `HttpOnly`, `Path=/`, `SameSite=Lax`). The client sends the same value back in the `X-CSRF-Token` header. Secret rotation is supported.
- **Session binding** - with `sessionId: (request) => ...`, the token is bound to a hash of the session id, so a token issued to someone else (or before login) is rejected.
- **Synchronizer token** - `mode: 'synchronizer'` keeps the token in the session. Any `request.session` with `get`/`set` works, including `@asterflow/session`.
- **Defense in depth** - `Sec-Fetch-Site` (Fetch Metadata) and `Origin`/`Referer` are checked against the server's own host and an exact-match `trustedOrigins` allowlist before the token is checked.
- **`request.csrfToken()`** - issues or reuses the token, and is idempotent within a request.
- **`request.csrfRotate()`** - always issues a new token (call it after login or any privilege change).
- **Per-route control** - `.csrf(false)` opts a route out (webhooks), and `.csrf({ header, bodyField, trustedOrigins, originCheck, fetchMetadata })` overrides options for that route.
- **Standardized errors** - every rejection is a `403` with the standard error body and a stable `code`.

## ❓ How to Use

Render the token on a safe request and send it back on unsafe ones:

```ts
import { Method } from '@asterflow/router'

export const form = Method.type(Method.GET).handler(({ request, response }) => {
  return response.success({ csrfToken: request.csrfToken() })
})

// The client sends `X-CSRF-Token: <token>`, or a `_csrf` field in a
// urlencoded/JSON body. The cookie travels on its own.
export const save = Method.type(Method.POST).handler(({ response }) => response.success({ ok: true }))

// Webhooks are authenticated in another way.
export const webhook = Method.type(Method.POST).csrf(false).handler(({ response }) => response.success({ ok: true }))
```

Binding to a session, and allowing a separate frontend origin:

```ts
app.use(csrfPlugin, {
  secrets: [process.env.CSRF_SECRET!, process.env.CSRF_SECRET_OLD!],
  sessionId: (request) => request.getHeaders()['x-session-id'],
  trustedOrigins: ['https://app.example.com', /^https:\/\/[a-z0-9-]+\.preview\.example\.com$/]
})
```

> Call `request.csrfRotate()` after login, logout or any privilege change (OWASP: regenerate the token with the session). In double-submit mode a token bound to the old session id also stops being valid on its own.

```ts
export const login = Method.type(Method.POST).handler(({ request, response }) => {
  // ...authenticate and regenerate the session...
  return response.success({ csrfToken: request.csrfRotate() })
})
```

Synchronizer mode (no secrets needed):

```ts
app.use(sessionPlugin, { /* ... */ }).use(csrfPlugin, { mode: 'synchronizer' })
```

### Options

| Option | Default | Notes |
| --- | --- | --- |
| `mode` | `'double-submit'` | or `'synchronizer'` |
| `secrets` | - | Required for double-submit. `[0]` signs and all of them verify. A secret shorter than 32 bytes logs a warning. |
| `allowUnboundTokens` | `false` | Silences the warning logged when double-submit runs without `sessionId` (see the threat model). |
| `selfOrigin` | - | The app's public origin(s), such as `'https://app.example.com'`. When set, the same-origin check compares scheme, host and port. |
| `cookie` | `{ name: '__Host-csrf', path: '/', sameSite: 'lax', secure: true, httpOnly: true }` | Without `secure`, the name defaults to `csrf`. |
| `header` | `'x-csrf-token'` | Case-insensitive. |
| `bodyField` | `'_csrf'` | Read only for `application/x-www-form-urlencoded` and JSON bodies. `false` disables it. |
| `maxBodyBytes` | `1048576` | Byte limit for the body read done to find the token. It is applied to the core limit (`request.maxBodyBytes`) only for that read and never raises the app's own `maxBodyBytes`. Bodies are counted as they stream, so chunked bodies without `Content-Length` are read too. A body over the limit, or one another plugin already consumed with `getBodyStream()`, is not inspected: it is rejected with `CSRF_TOKEN_MISSING` and a message saying the body was not inspected, so send the header. The read uses the core's memoized `getBody()`, so the handler gets the same value without a second read. Bodies parsed by Express are checked by the core; Fastify enforces its own `bodyLimit`. |
| `mask` | `false` | When `true`, `csrfToken()`/`csrfRotate()` return `base64url(pad + token XOR pad)` with a fresh random pad on every call (like Django), so a token embedded in a compressed HTTPS page cannot be recovered with BREACH. The plugin unmasks before comparing; the raw token is still accepted. |
| `ignoredMethods` | `GET, HEAD, OPTIONS, TRACE` | Safe methods (RFC 9110 §9.2.1). |
| `trustedOrigins` | `[]` | Exact `scheme://host[:port]` strings or RegExps. Each RegExp is anchored as `^(?:source)$` and loses its `g`/`y` flags, so `/example\.com/` does not match `https://example.com.attacker.net`. |
| `fetchMetadata` | `true` | Rejects any `Sec-Fetch-Site` other than `same-origin` or `none` (including `same-site`) unless the `Origin` is trusted. |
| `originCheck` | `'lenient'` | `'strict'` also rejects requests with neither `Origin` nor `Referer`. `false` disables the check. |
| `sessionId` | - | Binds double-submit tokens to the session. |
| `session` / `sessionKey` | `request.session` / `'_csrf'` | Synchronizer storage. |
| `tokenBytes` | `32` | Minimum 16. |

### Error codes

| Status | `code` | When |
| --- | --- | --- |
| 403 | `CSRF_FETCH_SITE_REJECTED` | `Sec-Fetch-Site` is cross-site or same-site, and the `Origin` is not trusted |
| 403 | `CSRF_ORIGIN_MISMATCH` | The `Origin`/`Referer` is foreign, `null` or malformed (or missing, in strict mode) |
| 403 | `CSRF_TOKEN_MISSING` | The cookie/session token or the submitted token is missing |
| 403 | `CSRF_TOKEN_INVALID` | The tokens differ, the signature is bad, or the session id is different |
| 403 | `CSRF_TOKEN_MALFORMED` | The submitted token is longer than 512 characters or contains `,` (a repeated header that the adapter joined as `a, b`) |
| 500 | `CSRF_SESSION_MISSING` | Synchronizer mode, and the request has no session |

```json
{ "error": "FORBIDDEN", "code": "CSRF_TOKEN_INVALID", "message": "CSRF token invalid" }
```

Only `csrfPlugin`, `CsrfError`, `CsrfFailures`, `CSRF_FAILURE_CODES`, `DEFAULT_CSRF_CONFIG` and the config/failure types are public. Everything else is internal.

Configuration errors (missing secrets, an invalid cookie name or origin) throw `CsrfError` when `listen()` runs, not on the first request.

### Threat model

- **Session binding matters.** Without `sessionId`, every double-submit token is only signed, not bound to a user. An attacker can take a valid token from their own visit, and if they can plant that cookie in a victim's browser (from a sibling subdomain, or over plain HTTP when the cookie is not `__Host-`), the pair verifies. `listen()` logs a warning in that case unless `allowUnboundTokens: true` is set. It also warns when the cookie name has no `__Host-` prefix (for example with `cookie.secure: false` or a custom name).
- **`same-site` is not trusted.** The W3C Fetch Metadata resource-isolation policy lets `Sec-Fetch-Site: same-site` through. This plugin does not, because a sibling subdomain is a common source of CSRF and cookie tossing. If an app on `admin.example.com` posts to `api.example.com`, add `https://admin.example.com` to `trustedOrigins`.
- **The cookie is verified first.** In double-submit mode the cookie signature and session binding are checked before the body is touched, so a forged cookie never costs a body read.
- **No duplicate cookie.** If the response already carries a `Set-Cookie` with the token cookie's name, the plugin does not append a second one.
- **Body reads are bounded.** The token is looked up in the body only after the cookie or session token was found, through the core's memoized `getBody()` under `maxBodyBytes` (the smaller of the plugin and app limits). Most cross-site rejections never touch the body.

### Why not `csurf`?

[`csurf`](https://github.com/expressjs/csurf) was deprecated in September 2022. Its double-submit secret cookie was not bound to the session or signed by default, so an attacker who could set cookies (from a subdomain, for example) could overwrite it ([write-up](https://fortbridge.co.uk/research/a-csrf-vulnerability-in-the-popular-csurf-package/)). It also accepted tokens from the query string and did not check `Origin`. This plugin signs and session-binds the cookie, uses the `__Host-` prefix, never reads tokens from the URL, and adds Fetch Metadata and `Origin` checks.

### Notes

- Without `selfOrigin`, `listen()` logs a warning while the origin check is enabled.
- Set `selfOrigin` to get a real same-origin check (scheme + host + port, RFC 6454). Without it, the plugin falls back to the `Host` header and ignores the scheme (like Go's `CrossOriginProtection`), so TLS-terminating proxies keep working. In that fallback, `http://example.com` is accepted by an `https://example.com` server, and a non-browser client controls `Host`.
- A `multipart/form-data` body is never read here, so multipart forms must send the header.
- A body read for the token is stored in `request.body`, and the handler receives it without reading the stream again.
- A request with no matching route skips every check, so the `404` stays intact.

## 🔗 Related Packages

- [@asterflow/cookie](https://www.npmjs.com/package/@asterflow/cookie) - `CookieSigner`, `CookieParser` and `CookieSerializer` are used for the token cookie. Registering `cookiePlugin` is not required.
- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built with `Plugin.create()` and mixins
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.csrf(...)` to `Method` via declaration merging
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - rejections use `errorBody`

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
