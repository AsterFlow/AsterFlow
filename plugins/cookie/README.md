<div align="center">

# @asterflow/cookie

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fcookie&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/cookie?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Typed cookie parsing, signed cookies with secret rotation and validated `Set-Cookie` helpers for AsterFlow requests and responses.

## 📦 Installation

```bash
bun add @asterflow/cookie@next
```

Register the plugin on an AsterFlow app:

```ts
import { AsterFlow } from 'asterflow'
import { cookiePlugin } from '@asterflow/cookie'

export const app = new AsterFlow()
  .use(cookiePlugin, {
    // At least 32 bytes each. [0] signs, every secret verifies: rotate by prepending a new one.
    secrets: [process.env.COOKIE_SECRET!, process.env.OLD_COOKIE_SECRET!],
    // Merged under every response.cookie(...) call. Default: Path=/; HttpOnly; SameSite=Lax
    defaults: { secure: true }
  })
```

### ✨ Features

- **Lazy parsing** - `request.cookies` reads the `Cookie` header only on first access and caches the result on the request. Parsing and `Set-Cookie` formatting are done by [`cookie`](https://github.com/jshttp/cookie) (jshttp): the first duplicate wins, quotes stay part of the value, malformed `%` sequences never throw, and the result has no prototype (`__proto__=x` is just a key).
- **Signed cookies** - HMAC-SHA256 bound to the cookie **name** (a signed value cannot be moved into another cookie), constant-time comparison, secret rotation (`isCookieRotated()` tells the handler to re-issue, `resignCookie()` keeps the original expiry) and optional server-side expiry (`maxAge` is signed into the value, so a replayed cookie stops working after it). Secrets are private: `JSON.stringify`/`util.inspect` of a signer never print them.
- **Validated `Set-Cookie`** - names must be RFC 7230 tokens, values are always percent-encoded, `Max-Age`/`Expires` are capped at 400 days, and `__Host-`/`__Secure-`/`__Http-`/`__Host-Http-` prefixes (case-insensitive, like browsers), `SameSite=None` and `Partitioned` (both require `Secure`), `Max-Age`, `Expires`, `Domain`, `Path` and the 4096-byte limit are checked before anything is sent.
- **Per-route schema** - `.cookies(schema, { signed })` verifies the listed signed cookies, validates with zod 3, zod 4 or [kfg](https://www.npmjs.com/package/kfg) and types `request.cookies` in that handler.
- **Reusable classes** - `CookieParser`, `CookieSerializer` and `CookieSigner` do not depend on the app (other plugins, like `@asterflow/auth`, use them directly).
- **Standardized errors** - an invalid cookie set answers `422` with the same `{ error, code, message, details }` shape as the core. Issues carry only `path` and `code`: cookie values (often session tokens) never reach the body or the logs.
- **Several scopes per name** - the same cookie name can be set or cleared on different `Path`/`Domain` scopes in one response (one `Set-Cookie` per scope).

## ❓ How to Use

Declare the cookies a route expects - the handler only runs once they pass the schema, and `request.cookies` is typed to match it:

```ts
import '@asterflow/cookie' // adds .cookies()
import { Method } from '@asterflow/router'
import { z } from 'zod'

// With @asterflow/fs the path comes from the file (e.g. routes/me.ts); `.openapi()` is optional.
export default new Method()
  .type(Method.GET)
  .cookies(
    z.object({ session: z.string().min(1), theme: z.enum(['dark', 'light']).default('light') }),
    { signed: ['session'] } // a tampered or unsigned `session` is dropped before validation
  )
  .handler(({ request, response }) => {
    const { session, theme } = request.cookies // { session: string, theme: 'dark' | 'light' }
    // Verified by an old secret: re-sign with secrets[0], keeping the original server-side expiry.
    const verified = request.unsignCookie('session')
    if (verified?.rotated) response.resignCookie('session', verified)
    return response.success({ session, theme })
  })
```

`listen()` rejects when a route uses `.cookies()` and the app did not register `cookiePlugin`, and a route added after `listen()` throws: the check is never skipped.

On a `.cookies(schema)` route, `request.cookies` is the **schema output**: signed cookies are already verified and keys the schema does not list are stripped (zod `object()`). `getCookie()`, `getSignedCookie()`, `unsignCookie()` and `isCookieRotated()` always read the raw `Cookie` header, so other plugins (like `@asterflow/auth`) and middlewares still see every cookie on that route.

Without a declared schema the helpers are still there and `request.cookies` is a plain string record. The members are typed as always present once the package is imported, but they exist only in apps that registered `cookiePlugin` (mixins are per app):

```ts
import '@asterflow/cookie'
import { Method } from '@asterflow/router'

export default new Method().type(Method.POST).handler(({ request, response }) => {
  const theme = request.getCookie('theme')         // string | undefined
  const session = request.getSignedCookie('session') // verified value or undefined

  response.signedCookie('session', 'user:42', { maxAge: 60 * 60 }) // also expires server-side after 1h
  response.clearCookie('legacy', { path: '/' })
  return response.success({ theme, session })
})
```

`response.cookie(name, value, options?)` sends a plain cookie (an option set to `undefined` keeps the plugin default), `response.signedCookie(...)` signs it with the primary secret (with `maxAge`/`expires`, from the call or the plugin `defaults`, the same lifetime is signed into the value; a lifetime that is already over, such as `maxAge: 0` or a past `expires`, clears the cookie and signs nothing) and `response.clearCookie(name, { path, domain })` expires it (`path`/`domain` must match the original cookie; call it once per scope to clear several). `response.getSetCookies()` lists the lines the plugin will send. `path` must start with `/` (an empty or relative path makes the browser fall back to the request's default path).

`response.resignCookie(name, request.unsignCookie(name))` re-issues a verified cookie (for example after rotation) with the primary secret and the **same** `expiresAt`, both in `Expires` and under the MAC: a cookie that expired server-side keeps expiring at the same instant instead of becoming valid forever. A result without `expiresAt` is signed like `signedCookie`; an `expiresAt` already in the past clears the cookie instead. Calling `signedCookie(name, verified.value)` would drop the signed expiry.

Using the classes directly (no plugin needed):

```ts
import { CookieParser, CookieSerializer, CookieSigner } from '@asterflow/cookie'

const signer = new CookieSigner(['a new secret with at least 32 bytes!', 'the old secret, also with 32+ bytes!'])
// A secret under CookieSigner.MIN_SECRET_BYTES (32) throws SECRET_TOO_SHORT, unless { allowWeakSecrets: true } is the second argument.
signer.hasWeakSecret // true only with allowWeakSecrets and a short secret
const header = CookieSerializer.serialize('session', signer.sign('session', 'user:42', { maxAge: 3600 }), { secure: true, httpOnly: true, path: '/', maxAge: 3600 })

const result = signer.unsign('session', CookieParser.parse(header.split(';')[0]).session ?? '') // the `Cookie` header of a request
if (result?.rotated) signer.sign('session', result.value, result.expiresAt ? { expiresAt: result.expiresAt } : undefined) // same expiry
result?.expiresAt // Date, when signed with maxAge/expiresAt (expired values return undefined)
signer.size       // number of secrets; the secrets themselves are private
JSON.stringify(signer) // '{"secrets":2}' - never the secret values (util.inspect is redacted too)
```

`sign`/`unsign` require the name to be an RFC 7230 token (no `=`, spaces or `;`): `sign` throws `INVALID_NAME` and `unsign` returns `undefined` otherwise, so the MAC input `name=value` is never ambiguous. The signed lifetime (`maxAge` or `expiresAt`) is capped at 400 days, the same cap the browser applies to `Max-Age`.

Parsed jars (`CookieParser.parse`, `request.cookies` before a schema runs) and `unsign` results are frozen, so code that receives them cannot change what other readers see.

### From another plugin

A plugin that runs on an app with `cookiePlugin` (like `@asterflow/auth`) reads cookies through the request, which already uses the app's configured signer and caches each verification per request:

```ts
import { CookieState } from '@asterflow/cookie'
import { Plugin } from '@asterflow/plugin'

export const whoami = Plugin.create({ name: 'whoami' }).on('onRequest', ({ request, logger }) => {
  const token = request.getSignedCookie('session')  // verified value, or undefined
  const result = request.unsignCookie('session')    // { value, rotated, expiresAt? }

  // Or the app's signer itself (throws CookieError SECRET_MISSING without `secrets`):
  const signer = CookieState.signer(request)
  const same = signer.unsign('session', request.getCookie('session') ?? '')
  logger.debug('session cookie', { signed: token !== undefined, rotated: result?.rotated, valid: same !== undefined })
})
```

`CookieState.of(target)`, `CookieState.signer(target)` and `CookieState.requireSigner(state)` are the read-only public surface (`target` is any request/response created by the app). Binding the state is internal to the plugin and not exported, so code outside the package cannot replace an app's signer or defaults.

### Sharing state with other plugins

`CookieState.for(instance)` returns the app instance's `ResolvedCookieState` (`{ signer?, defaults }`), or `undefined` when `cookiePlugin` is not registered. Call it from a `beforeInitialize` hook: if the cookie plugin's own hook has not run yet, the state is resolved there from the same config, so registration order does not matter.

```ts
import { CookieState } from '@asterflow/cookie'
import { Plugin } from '@asterflow/plugin'

export const myPlugin = Plugin.create({ name: 'my-plugin' }).on('beforeInitialize', ({ instance, logger }) => {
  const state = CookieState.for(instance)   // ResolvedCookieState | undefined
  const signer = state?.signer         // the app's CookieSigner (when `secrets` is set)
  const defaults = state?.defaults     // merged default attributes
  logger.debug('cookies', { signed: signer !== undefined, path: defaults?.path })
})
```

To send a line serialized elsewhere through the plugin's scope map, use `response.setCookieLine(name, line, { domain, path })`: it replaces any earlier line of the same name + Domain + Path (including one from `cookie`/`clearCookie`), so one response never carries two conflicting lines for the same cookie. `@asterflow/session` uses both.

An invalid cookie set answers with the standard error body:

```json
{
  "error": "VALIDATION_ERROR",
  "code": "COOKIE_VALIDATION_FAILED",
  "message": "Invalid cookies",
  "details": { "issues": [{ "path": ["session"], "code": "invalid_type" }] }
}
```

A route that lists `signed` cookies on an app without `secrets`, and invalid `secrets` (an empty list, an empty string or fewer than 32 bytes), make `listen()` reject with a `CookieError` (`SECRET_MISSING` / `INVALID_SECRET` / `SECRET_TOO_SHORT`). Generate a secret with `openssl rand -base64 32`; `allowWeakSecrets: true` accepts short ones with a warning, for local use only. A value that is not a zod or kfg schema makes `.cookies()` throw a `TypeError` when the route is defined. A signed route registered after `listen()` on such an app answers `500` with `COOKIE_SECRET_MISSING`.

### ⚠️ Notes

- Bun/Fetch `Headers` join duplicate `Cookie` headers with `, `, which cannot be split safely; Node joins them with `; ` (supported).
- The plugin keeps its `Set-Cookie` lines apart from the core `setCookie` (which holds one value per name in `response.context.cookies`) and writes them with the core `appendHeader` (the same lines as `response.appendCookie`), replacing only its own earlier line of the same scope; `response.context.cookies` only shows cookies set through the core `setCookie`. Per-request caches live in `request.locals.cookie`.
- Without `maxAge`, a signed cookie only proves integrity: enforce session expiry on the server (or sign with `maxAge`).

### Reading the plugin config

`cookiePlugin` is created with `Plugin.create({ name: 'cookie', flatten: false })`: its config (`secrets`, `cookie`, ...) is **not** merged into the handler's flattened `plugins` object, so it never collides with the same keys (`secrets`, `cookie`) of `@asterflow/session` and `@asterflow/csrf`. Registration is unchanged (`app.use(cookiePlugin, { ... })`); read the resolved config with `app.plugin(cookiePlugin)` (or `app.plugin('cookie')`), never `plugins.secrets`/`plugins.cookie`.

## 🔗 Related Packages

- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()` and per-app mixins
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.cookies(...)` to `Method` via declaration merging
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - `cookies`, `getCookie()`, `getSignedCookie()`, `unsignCookie()` and `isCookieRotated()` are mixed into `AsterRequest`
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - `cookie()`, `signedCookie()`, `resignCookie()` and `clearCookie()` are mixed into `AsterResponse`

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
