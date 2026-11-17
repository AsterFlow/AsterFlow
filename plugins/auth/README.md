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
bun install @asterflow/auth
```

Register the plugin with the strategies you accept (order = try order):

```ts
import { AsterFlow } from 'asterflow'
import { JWT } from '@asterflow/jwt'
import { authPlugin, ApiKeyStrategy, BearerStrategy } from '@asterflow/auth'

const jwt = new JWT({ secret: process.env.JWT_SECRET! })

const app = new AsterFlow()
  .use(authPlugin, {
    realm: 'api',
    strategies: [
      new BearerStrategy({ jwt, toUser: (claims) => ({ id: claims.sub! }) }),
      new ApiKeyStrategy({ validate: async (key) => await findServiceByKey(key) })
    ]
  })
```

### ✨ Features

- **No crypto of its own** - JWT verification, algorithm pinning and JWKS come from `@asterflow/jwt`; cookies are read with `@asterflow/cookie`'s `CookieParser`/`CookieSigner`.
- **Strategies** - `BearerStrategy` (JWT), `ApiKeyStrategy` (header, opt-in query, constant-time compare, async `validate`) and any subclass of `AuthStrategy`.
- **Passport-style chaining** - a strategy answers `skip` (no credential), `success` or `fail`; a later success beats an earlier failure, and if every strategy skips the `401` carries one `WWW-Authenticate` challenge per strategy.
- **Route guards** - `.auth({ strategies, roles, scopes, optional, authorize })` on `Method`, or `AuthMiddleware` for `use: [...]`.
- **Typed `request.user`** - per route (`.auth<User>()`) or globally through the `AuthRegister` augmentation; `optional: true` types it as `User | undefined`.
- **Safe errors** - fixed public codes and messages through `errorBody`; the token and the exact verification reason never reach the body (they go to the logs only: debug for rejected credentials, error for server-side failures).

## ❓ How to Use

```ts
import { Method } from '@asterflow/router'

export default new Method({ path: '/admin' })
  .auth<{ id: string }>({ roles: ['admin'], scopes: ['users:read'] })
  .handler(({ request, response }) => response.success({ id: request.user.id, via: request.auth.strategy }))
```

| Option | Meaning |
|---|---|
| `strategies` | Names accepted on this route (default: `defaultStrategies`, else all). Unknown names fail `listen()`. |
| `roles` | Any of these roles (from the strategy, or `user.roles`). Missing → `403 FORBIDDEN`, no challenge. |
| `scopes` | All of these scopes. Missing → `403 INSUFFICIENT_SCOPE` with `error="insufficient_scope", scope="..."`. |
| `optional` | No credential → handler runs with `request.user` undefined. A **present but invalid** credential is still `401`. |
| `authorize(user, request)` | Anything but `true` → `403`. A throw is a server failure → logged `500 INTERNAL`. |

Register a global user type:

```ts
declare module '@asterflow/auth' {
  interface AuthRegister { user: { id: string, roles: string[] } }
}
```

Token sources (`AuthTokenSource`): `authorization(scheme)`, `header(name)`, `cookie(name, { signer })`, `query(name)`. The first source that finds a value wins, so list the header first to give it precedence:

```ts
new BearerStrategy({ jwt, sources: [AuthTokenSource.authorization(), AuthTokenSource.cookie('session', { signer })] })
```

Custom strategy:

```ts
class HmacStrategy extends AuthStrategy<{ id: string }> {
  readonly name = 'hmac'
  readonly scheme = 'HMAC'
  async authenticate(request) {
    const signature = request.getHeaders()['x-signature']
    if (!signature) return AuthResult.skip()
    return await verify(signature) ? AuthResult.success({ id: 'svc' }) : AuthResult.fail('TOKEN_INVALID')
  }
}
```

Without the route extension, use the middleware (it also puts `user`/`auth` in the handler context) or check manually with `app.auth`:

```ts
new Method({ path: '/mw', use: [new AuthMiddleware(app.auth, { roles: ['admin'] })] })
// Built from a strategy list or config instead of app.auth? Pass a logger as the third argument;
// otherwise AuthGuard.defaultLogger sends server-side failures to console.error.

const result = await app.auth.authenticate(request, { strategies: ['apiKey'] }) // throws AuthError
```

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

## 🔗 Related Packages

- [@asterflow/jwt](https://www.npmjs.com/package/@asterflow/jwt) - JWT/JWKS verification and the `Bearer` challenge
- [@asterflow/cookie](https://www.npmjs.com/package/@asterflow/cookie) - cookie parsing and signed cookies for token sources
- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()`
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.auth(...)` to `Method` and provides `Middleware`
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - `errorBody` for every rejection

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
