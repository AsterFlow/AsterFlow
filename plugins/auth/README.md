<div align="center">

# @asterflow/auth

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fauth&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/auth?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Strategy-based authentication: bearer JWT, API keys and your own strategies, with a typed `request.user`, role/scope guards and standard `401`/`403` answers.

## 📦 Installation

```bash
bun add @asterflow/auth@next
```

Register the plugin with the strategies you accept (order = try order):

```ts
import { AsterFlow } from 'asterflow'
import { JWT } from '@asterflow/jwt'
import { authPlugin, ApiKeyStrategy, BearerStrategy } from '@asterflow/auth'

interface Account { id: string, roles: string[] }

// Your database.
const accounts = new Map<string, Account>([['u1', { id: 'u1', roles: ['admin'] }]])
const services = new Map<string, Account>()

const jwt = new JWT({ secret: process.env.JWT_SECRET, sign: { expiresIn: '15m' } })

export const app = new AsterFlow()
  .use(authPlugin, {
    realm: 'api',
    strategies: [
      // null, undefined or false from toUser()/validate() means "nobody": the answer is 401.
      new BearerStrategy({ jwt, toUser: async (claims) => accounts.get(String(claims.sub)) }),
      new ApiKeyStrategy({ validate: async (key) => services.get(key) })
    ]
  })
```

> **`@asterflow/auth` or `@asterflow/jwt`?** Use `@asterflow/auth` when you accept more than one kind of credential, need roles, or want `request.user` to be your own user. Use `.jwt()` of `@asterflow/jwt` when every client sends a JWT and the claims are all the handler needs. Both answer the same way when `authorize` returns something other than `true` (403) or throws (500). Do not put both guards on one route.

### ✨ Features

- **No crypto of its own** - JWT verification, algorithm pinning and JWKS come from `@asterflow/jwt`; cookies are read with `parseCookie` from [`cookie`](https://github.com/jshttp/cookie) and verified with `@asterflow/cookie`'s `CookieSigner`.
- **Strategies** - `BearerStrategy` (JWT), `ApiKeyStrategy` (header, opt-in query, constant-time compare, async `validate`) and any subclass of `AuthStrategy`.
- **A lookup that finds nobody never authenticates** - `null`, `undefined` and `false` from `validate()`, `toUser()`, `keys` or a custom strategy are always `401 TOKEN_INVALID`, also on `optional` routes.
- **Checked at boot** - `listen()` fails when a route uses `.auth()` and `authPlugin` is not registered, on an unknown strategy and, through `AuthStrategy.ready()`, on a missing, short or malformed JWT key.
- **Passport-style chaining** - a strategy answers `skip` (no credential), `success` or `fail`; a later success beats an earlier failure, and if every strategy skips the `401` carries one `WWW-Authenticate` challenge per strategy.
- **Route guards** - `.auth({ strategies, roles, scopes, optional, authorize })` on `Method`, or `AuthMiddleware` via `.use(new AuthMiddleware(...))`.
- **Typed `request.user`** - per route (`.auth<User>()`) or globally through the `AuthRegister` augmentation; `optional: true` types it as `User | undefined`.
- **Safe errors** - fixed public codes and messages in the standard error body; the token and the exact verification reason never reach the body (they go to the logs only: debug for rejected credentials, error for server-side failures).

## ❓ How to Use

```ts
import '@asterflow/auth' // adds .auth()
import { Method } from '@asterflow/router'

// routes/admin.ts: with @asterflow/fs the path comes from the file
export default new Method()
  .type(Method.GET)
  .auth<{ id: string }>({ roles: ['admin'], scopes: ['users:read'] })
  .handler(({ request, response }) => response.success({ id: request.user.id, via: request.auth.strategy }))
```

| Option | Meaning |
|---|---|
| `strategies` | Names accepted on this route (default: `defaultStrategies`, else all). Unknown names fail `listen()`. |
| `roles` | Any of these roles (see [Roles](#roles)). Missing → `403 FORBIDDEN`, no challenge. |
| `scopes` | All of these scopes. Missing → `403 INSUFFICIENT_SCOPE` with `error="insufficient_scope", scope="..."`. |
| `optional` | No credential → handler runs with `request.user` undefined. A **present but invalid** credential is still `401`. |
| `authorize(user, request)` | Anything but `true` → `403`. A throw is a server failure → logged `500 INTERNAL`. |

`listen()` rejects when a route uses `.auth()` and the app did not register `authPlugin`, and a route added after `listen()` throws: the check is never skipped. An app that only uses `AuthMiddleware` does not need the plugin.

### Roles

The roles checked by `roles` (and shown in `request.auth.roles`) come from:

1. `BearerStrategy` with `toUser()`: the `roles` array of the user it returned, even when it is empty. The token may be older than the user record, so a role removed from the user stops working at once, whatever the token says.
2. `BearerStrategy` without `toUser()`, or with a user that has no `roles` array: the `roles` claim of the token, as an array or a space-separated string. `rolesClaim: 'groups'` reads another claim.
3. `ApiKeyStrategy`: the `roles` array of the user.
4. A custom strategy: `AuthResult.success(user, { roles })`, or the `roles` array of the user when it passes none.

`scopes` come from the token (`scope` or `scp`) with `BearerStrategy`, and from the user or the strategy otherwise.

### Types and token sources

With `@asterflow/openapi` on the instance, `.auth()` routes are documented automatically: each one gets a security requirement per strategy declared in the openapi `securitySchemes` (otherwise `bearerAuth`), plus `{}` when `optional: true`; calling `.openapi()` is optional and only enriches the operation.

Register a global user type:

```ts
import '@asterflow/auth'

declare module '@asterflow/auth' {
  interface AuthRegister { user: { id: string, roles: string[] } }
}
```

Token sources (`AuthTokenSource`): `authorization(scheme)`, `header(name)`, `cookie(name, { signer })`, `query(name)`. Each returns an `AuthTokenReader`, a plain `(request) => string | undefined`, so any such function is a source too. The first source that finds a value wins, so list the header first to give it precedence:

```ts
import { AuthTokenSource, BearerStrategy } from '@asterflow/auth'
import { CookieSigner } from '@asterflow/cookie'

const signer = new CookieSigner(process.env.COOKIE_SECRET!)

export const bearer = new BearerStrategy({
  jwt: { secret: process.env.JWT_SECRET },
  sources: [AuthTokenSource.authorization(), AuthTokenSource.cookie('session', { signer })]
})
```

Custom strategy:

```ts
import { AuthResult, AuthStrategy, type AuthOutcome } from '@asterflow/auth'
import type { AsterRequest } from '@asterflow/request'
import { createHmac, timingSafeEqual } from 'node:crypto'

/** `X-Signature: hex(hmac(secret, "GET /path"))` */
export class HmacStrategy extends AuthStrategy<{ id: string }> {
  readonly name = 'hmac'
  readonly scheme = 'HMAC'

  constructor(private readonly secret: string) { super() }

  async authenticate(request: AsterRequest): Promise<AuthOutcome<{ id: string }>> {
    const signature = request.getHeaders()['x-signature']
    if (!signature) return AuthResult.skip()
    const expected = createHmac('sha256', this.secret).update(`${request.getMethod()} ${request.getTarget()}`).digest()
    const given = Buffer.from(signature, 'hex')
    const valid = given.length === expected.length && timingSafeEqual(given, expected)
    return valid ? AuthResult.success({ id: 'svc' }) : AuthResult.fail('TOKEN_INVALID')
  }
}
```

`ready()` is optional: override it to check the configuration of the strategy. `listen()` awaits it, and a rejection stops the boot.

Inside `validate()` and `toUser()`, throw an `AuthError` to choose the answer, for example `throw new AuthError('User blocked', 'TOKEN_INVALID')` for a `401`. Any other exception is a server failure: `503` from `validate()` and `500` from `toUser()`.

Without the route extension, use the middleware (it also puts `user`/`auth` in the handler context) or check manually with `app.auth`. `authenticate()` throws an `AuthError`: answer it with `toResponse()`, because an error that leaves the handler is a `500`.

```ts
import { ApiKeyStrategy, AuthError, AuthMiddleware, authPlugin } from '@asterflow/auth'
import { Method } from '@asterflow/router'
import { AsterFlow } from 'asterflow'

const app = new AsterFlow()
  .use(authPlugin, { strategies: [new ApiKeyStrategy({ keys: { 'my-service-key': { id: 'billing', roles: ['admin'] } } })] })

app.controller(new Method({ path: '/admin' })
  .use(new AuthMiddleware(app.auth, { roles: ['admin'] }))
  .handler(({ user, response }) => response.success({ user })))

app.controller(new Method({ path: '/manual' }).handler(async ({ request, response }) => {
  try {
    const result = await app.auth.authenticate(request, { strategies: ['apiKey'] })
    return response.success({ user: result?.user })
  } catch (error) {
    return AuthError.from(error).toResponse(response, { realm: 'api' }) // 401, 403... with the challenge
  }
}))
```

`AuthMiddleware` also accepts a list of strategies or a config instead of `app.auth`. Pass a logger as the third argument then, or `AuthGuard.defaultLogger` sends server-side failures to `console.error`. `listen()` does not know those strategies: call `await strategy.ready()` yourself to find a bad key at boot.

Responses:

| Situation | Status | `code` | Headers |
|---|---|---|---|
| No credential | 401 | `TOKEN_MISSING` | `WWW-Authenticate` per strategy, no `error` |
| Invalid / expired | 401 | `TOKEN_INVALID` / `TOKEN_EXPIRED` | `error="invalid_token"` on the failing strategy |
| Malformed `Authorization` | 400 | `INVALID_REQUEST` | `error="invalid_request"` |
| Role or `authorize` denied | 403 | `FORBIDDEN` | none |
| Scope missing | 403 | `INSUFFICIENT_SCOPE` | `error="insufficient_scope", scope="..."` |
| JWKS unavailable / `validate()` threw | 503 | `UNAVAILABLE` | `Retry-After` (`retryAfter`, default `DEFAULT_AUTH_CONFIG.retryAfter` = 30) |
| Strategy or `toUser` threw (server bug) | 500 | `INTERNAL` | none (logged at error level) |

When several strategies fail, the most severe failure answers: `UNAVAILABLE`/`INTERNAL` > `INVALID_REQUEST` > `TOKEN_EXPIRED`/`TOKEN_INVALID`. Every server-side failure is logged at error level; causes never reach the response body.

Every auth error response carries `Cache-Control: no-store`. Guarded routes that pass get `Cache-Control: private` unless the handler sets its own, so shared caches do not store responses that depend on an API key header or cookie (which, unlike `Authorization`, do not trigger RFC 9111 §3.5).

Unknown routes still answer `404`; the guard only runs on routes with `.auth()`.

### Reading the plugin config

The plugin config holds the strategies, and with them your keys, so it is not merged into the handler's `plugins` object. Read it with `app.plugin(authPlugin)`.

## 🔗 Related Packages

- [@asterflow/jwt](https://www.npmjs.com/package/@asterflow/jwt) - JWT/JWKS verification and the `Bearer` challenge
- [@asterflow/cookie](https://www.npmjs.com/package/@asterflow/cookie) - cookie parsing and signed cookies for token sources
- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()`
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.auth(...)` to `Method` and provides `Middleware`
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - `HttpErrorBody` for every rejection

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
