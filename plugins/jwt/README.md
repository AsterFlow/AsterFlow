<div align="center">

# @asterflow/jwt

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fjwt&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/jwt?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Signs and verifies JSON Web Tokens with WebCrypto, with no dependencies outside AsterFlow. It also adds a `.jwt()` route guard that reads the Bearer token, checks it, and puts the verified payload on `request.jwt` with its type.

## 📦 Installation

```bash
bun add @asterflow/jwt@next
```

Register the plugin on an AsterFlow app:

```ts
import { AsterFlow } from 'asterflow'
import { jwtPlugin } from '@asterflow/jwt'

const app = new AsterFlow()
  .use(jwtPlugin, { secret: process.env.JWT_SECRET, sign: { expiresIn: '15m', issuer: 'my-api' } })

export const token = await app.jwt.sign({ sub: 'user-1', scope: 'read:me' })
```

> **`@asterflow/jwt` or `@asterflow/auth`?** Use `.jwt()` when every client sends a JWT and the claims are all the handler needs. Use `@asterflow/auth` (built on this package) when you also accept API keys or other credentials, need roles, or want `request.user` to be your own user. Do not put both guards on one route.

### ✨ Features

- **Every common JWS algorithm**: HS256/384/512, RS256/384/512, PS256/384/512, ES256/384/512 (raw `R||S` signatures, RFC 7518 §3.4) and EdDSA/Ed25519 (RFC 8037 / RFC 9864). Everything runs on `crypto.subtle`, which works the same on Node and Bun.
- **Keys from any source**: a secret string or bytes, PEM (`PUBLIC KEY` SPKI / `PRIVATE KEY` PKCS8), JWK, or a `CryptoKey`. Each `JWTKey` is bound to a single algorithm, and its type, curve and size are checked when it is imported. A bad key makes `listen()` fail; you don't find out on the first request.
- **Safe by default (RFC 8725)**:
  - `none` is never accepted, and the algorithm allowlist is tied to the configured keys, so HS256 cannot be checked against an RSA public key (alg confusion).
  - `exp` is required. `sign()` throws `PAYLOAD_INVALID` when a claim in `verify.requiredClaims` (default `['exp']`) is missing, so set `sign.expiresIn` or pass `expiresIn`; for tokens that never expire, set `verify: { requiredClaims: [] }`. Tokens longer than 8192 bytes are rejected before they are decoded.
  - A token that carries `aud` is rejected when no `verify.audience` is configured (RFC 7519 §4.1.3), so a token issued for another service is not replayed here. Set `verify.strictAudience: false` only for legacy issuers.
  - `sign()` refuses registered claims of the wrong type (`exp: 'soon'`, `aud: 5`) with `PAYLOAD_INVALID`, instead of producing a token that `verify()` would always reject.
  - A wrong `algorithm` fails at boot: `{ secret, algorithm: 'RS256' }` or an `algorithm` that no signing key is bound to throws `KEY_ALG_MISMATCH`.
  - `zip`, nested JWTs, `b64: false` and unknown `crit` entries are refused, and `jku`/`x5u`/`jwk` are never followed.
- **Claim validation**: `exp`, `nbf`, `iat`/`maxAge`, `iss`, `aud`, `sub`, `typ` (`at+jwt`), `requiredClaims`, `clockTolerance` and an `isRevoked` hook.
- **JWKS (RFC 7517)**: a local set, or a remote URL that is cached for 10 minutes. Only public signing keys are used: `oct` entries or any private member (`d`, `k`, `p`...) are ignored, and HMAC tokens never consult the JWKS. Remote lookups share one request while it is in flight, wait 30 s (`cooldown`) before fetching again for an unknown `kid` or after a failed fetch, time out after 5 s (body included), refuse redirects, and cap the body at 512 KiB (`maxBytes`) and 100 keys (`maxKeys`). A failed refresh keeps the old keys for at most `maxStale` (24 h) past `cacheMaxAge`. A token without `kid` tries up to 5 matching keys, and a token whose key is not among the static keys falls back to the JWKS.
- **Route guard (RFC 6750)**: the token is read from `Authorization: Bearer` (or from a cookie if you enable one). Failures answer `401` with a `WWW-Authenticate: Bearer` challenge, `400` for `invalid_request` and `403` for `insufficient_scope`. If the JWKS endpoint is down, the answer is `503` with `Retry-After: 30`.
- **Fails at boot**: a route with `.jwt()` on an app without `jwtPlugin` makes `listen()` reject (and throws when it is added after `listen()`), so a guard is never skipped. A bad key, or routes with `.jwt()` and no verification key (`secret`, `publicKey`, `privateKey`, `keys` or `jwks`), make `listen()` reject with `KEY_INVALID` instead of answering 401 to every request.
- **OpenAPI without boilerplate**: with `@asterflow/openapi` installed on the app, routes using `.jwt()` are documented with bearer security automatically; calling `.openapi()` is optional and only enriches the operation (covered by `test/openapi.test.ts`). A `.jwt({ optional: true })` route is documented with optional security (`[{ bearerAuth: [] }, {}]`). To change it for one route use `.openapi({ security: [] })` or `.openapi({ hide: true })`; to turn it off for the whole app pass `autoSecurity: false` to the openapi plugin.
- **Private responses**: errors carry `Cache-Control: no-store`, and guarded routes that pass get `Cache-Control: private` unless the handler sets its own.
- **No leaks**: the response only ever carries a broad public code with a fixed message. The exact reason goes to `logger.debug`, and the token is never logged.

## ❓ How to Use

Protect a route with `.jwt()`. Inside the handler, `request.jwt` is the verified payload and is never `undefined`:

```ts
import '@asterflow/jwt' // adds .jwt()
import { Method } from '@asterflow/router'

// With @asterflow/fs the path comes from the file (e.g. routes/me.ts); no path is declared here.
export default new Method()
  .type(Method.GET)
  .jwt({ scopes: ['read:me'] })
  .handler(({ request, response }) => response.success({ id: request.jwt.sub }))
```

Without `@asterflow/fs`, give the path yourself: `new Method({ path: '/me' })`, or a group such as `new Router({ path: '/users' }).path('me')` (see the `@asterflow/router` README).

Route options:

```ts
import '@asterflow/jwt'
import { Method } from '@asterflow/router'

export const feed = new Method({ path: '/feed' }).jwt({
  optional: true,                          // no token -> handler runs with request.jwt undefined (invalid token is still 401)
  scopes: ['feed:read'],                   // all required; checked against `scope` (string or array) and `scp`
  authorize: (payload) => payload.role === 'admin', // anything but true -> 403; a throw -> logged 500
  verify: { audience: 'feed-service' },    // per-route verify overrides
  cookie: false                            // per-route cookie override
}).handler(({ request, response }) => response.success({ reader: request.jwt?.sub ?? null }))
```

Type the payload once for the whole app by augmenting `JWTRegister`. To type a single route, pass a generic: `.jwt<Claims>()` gives `request.jwt: Claims`, and `.jwt<Claims>({ optional: true })` gives `Claims | undefined` (a non-literal `optional: boolean` also gives `Claims | undefined`):

```ts
import '@asterflow/jwt'

declare module '@asterflow/jwt' {
  interface JWTRegister { payload: { sub: string, role?: 'admin' | 'user', scope?: string } }
}
```

Asymmetric keys and a remote JWKS:

```ts
import { jwtPlugin } from '@asterflow/jwt'
import { AsterFlow } from 'asterflow'

export const issuer = new AsterFlow()
  .use(jwtPlugin, { privateKey: process.env.JWT_PRIVATE_PEM, algorithm: 'ES256', sign: { kid: '2026-11', expiresIn: '15m' } })

export const api = new AsterFlow().use(jwtPlugin, {
  jwks: 'https://issuer.example.com/.well-known/jwks.json',
  verify: { issuer: 'https://issuer.example.com/', audience: 'my-api', typ: 'at+jwt' }
})
```

The library works on its own too:

```ts
import { JWT, JWTKey, JWTError } from '@asterflow/jwt'

const { privateKey } = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair
const jwk = await crypto.subtle.exportKey('jwk', privateKey)

const jwt = new JWT({ keys: [await JWTKey.fromJWK(jwk, 'EdDSA')], sign: { expiresIn: '15m' } })
await jwt.algorithms() // allowlist derived from the imported keys
const token = await jwt.sign({ sub: 'user-1' })
try {
  const { payload, header } = await jwt.verify(token, { maxAge: '1h' })
  console.log(payload.sub, header.alg)
} catch (error) {
  if (error instanceof JWTError) console.log(error.code) // e.g. TOKEN_EXPIRED, SIGNATURE_INVALID, ALG_NOT_ALLOWED
}
```

A rejected token answers with the standard error body. The `error` field is the canonical label of the status, `code` is the public reason, and a `WWW-Authenticate` header comes with it:

```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer realm="api", error="invalid_token", error_description="The access token expired"

{ "error": "UNAUTHORIZED", "code": "TOKEN_EXPIRED", "message": "The access token expired" }
```

> **Cookies**: with `cookie: 'access_token'`, the browser sends the token by itself, so cookie-authenticated routes need CSRF protection (see `@asterflow/csrf`). If both are present, the `Authorization` header wins over the cookie.

> **Config and secrets**: the plugin config (`secret`, `privateKey`, ...) is not merged into the handler's `plugins` object. Use `app.jwt` to sign and verify, or `app.plugin(jwtPlugin)` to read the config.

### Verify cache

`verify.cache` keeps the result of the signature check of up to that many tokens (off by default):

```ts
import { jwtPlugin } from '@asterflow/jwt'
import { AsterFlow } from 'asterflow'

export const app = new AsterFlow()
  .use(jwtPlugin, { secret: process.env.JWT_SECRET, sign: { expiresIn: '15m' }, verify: { cache: 1000 } })
```

- The time window, the claims and `isRevoked` are still checked on every call.
- Every call returns its own copy of the payload and the header, so a handler that changes `request.jwt` does not affect other requests.
- A token checked with a remote JWKS is reused only while that key set is fresh. Once the set expires or is fetched again, the signature is checked again, so a withdrawn key stops working at the same time as without the cache.
- `app.jwt.clearCache()` forgets every token.

A custom `JWKSet` is not cached unless it overrides the `revision` getter with an object that changes whenever its keys do.

### Key rotation

`sign.kid` names the key that signs. To rotate, put the new key first and keep the old one until its last token expires:

```ts no-run
import { JWT, JWTKey } from '@asterflow/jwt'

export const jwt = new JWT({
  keys: [
    await JWTKey.fromSecret(process.env.JWT_SECRET!, 'HS256', { kid: '2' }), // signs and verifies
    await JWTKey.fromSecret(process.env.JWT_SECRET_OLD!, 'HS256', { kid: '1' }) // verifies older tokens
  ],
  sign: { expiresIn: '15m' }
})
```

With PEM or `CryptoKey` pairs, `{ privateKey: newPrivate, publicKey: oldPublic, algorithm: 'ES256', sign: { kid: '2' } }` signs with the new key and still verifies the tokens of the old one.

### Reusing the building blocks in a custom auth layer

`BearerToken`, `JWTError` and `AuthChallenge` are public, so another auth layer (e.g. `@asterflow/auth`) can reuse the parser, the safe error mapping and the challenge builder:

```ts
import { AuthChallenge, BearerToken, JWT, JWTError } from '@asterflow/jwt'
import { Plugin } from '@asterflow/plugin'

const jwt = new JWT({ secret: process.env.JWT_SECRET })

export const myAuth = Plugin.create({ name: 'my-auth' }).on('onRequest', async ({ request, response, logger }) => {
  try {
    // Header-only parser (RFC 6750 §2.1): undefined when absent or another scheme,
    // throws JWTError INVALID_REQUEST for a malformed Bearer credential.
    const token = BearerToken.fromAuthorization(request.getHeaders().authorization)
    if (token) await jwt.verify(token)
  } catch (error) {
    const jwtError = JWTError.from(error)
    // Safe public view: never includes error.message.
    const { status, publicCode, message } = jwtError.toPublic()
    logger.debug(message, { status, publicCode })
    // Precomputed challenge(s) replace the generated Bearer one on 400/401 and on 403 insufficient_scope only
    // (RFC 6750 §3.1; never on 503/500). Empty values or values with CR/LF/NUL throw (see below).
    return jwtError.toResponse(response, { realm: 'shop', challenge: [AuthChallenge.build('Basic', { realm: 'shop' }), 'Bearer realm="shop"'] })
  }
})

// Any scheme; every value is a quoted-string (RFC 9110 §5.6.4), undefined params are skipped,
// invalid scheme/param names throw TypeError.
AuthChallenge.build('DPoP', { realm: 'shop', algs: 'ES256' }) // DPoP realm="shop", algs="ES256"
AuthChallenge.quote('a"b') // a\"b
AuthChallenge.isSafe('a\tb') // true; false for empty/blank or any control char except HTAB

// Token68 form (RFC 9110 §11.2): AuthChallenge.token68('Negotiate', 'YII...==')
// quote() keeps HTAB, strips other controls and escapes \ and ".
```

#### Delegating from another auth layer (no body written twice)

`AuthChallenge.parse(scheme, header)` reads any `Authorization` scheme, and `toResponse()` answers with your own codes:

```ts
import { AuthChallenge, JWTError } from '@asterflow/jwt'
import { Plugin } from '@asterflow/plugin'

export const loginService = Plugin.create({ name: 'login-service' }).on('onRequest', ({ request, response }) => {
  try {
    const basic = AuthChallenge.parse('Basic', request.getHeaders().authorization)
    if (!basic) return
    throw new Error('login service down')
  } catch (error) {
    return JWTError.from(error).toResponse(response, {
      realm: 'shop',
      publicCode: 'UNAVAILABLE', // your own codes are accepted
      message: 'Login service down'
    })
  }
})
```

`AuthChallenge.parse` follows RFC 9110 §11.4 (`<scheme> 1*SP token68`):

- It returns `undefined` when the header is absent or uses another scheme (the comparison ignores ASCII case).
- A malformed credential of that scheme (empty, TAB, inner space, duplicates joined by a comma, CR/LF, longer than `AuthChallenge.MAX_LENGTH`) throws `JWTError` `INVALID_REQUEST`. An invalid scheme argument throws a `TypeError`.
- `BearerToken.fromAuthorization(value)` is `AuthChallenge.parse('Bearer', value)`.

Options of `jwtError.toResponse(response, options)`:

| Option | Effect |
| --- | --- |
| `realm`, `scopes` | Parameters of the generated `Bearer` challenge. |
| `challenge` | One or more challenges that replace the generated one. `false` or `[]` sends none; on a 401 this breaks RFC 9110 §15.5.2, so use it only when that is your choice. An empty or unsafe value (CR/LF/NUL) throws `JWTError` `INTERNAL` before anything is written, for the statuses that use the challenge (400, 401 and 403 `insufficient_scope`). |
| `retryAfter` | Seconds of `Retry-After` on a 503 (default 30). `false` writes nothing and keeps one set earlier (for example by rate-limit); a number that is not a safe integer >= 0 is left out. |
| `publicCode`, `message` | Code and message of the body. Control characters are removed. |
| `describe` | With `message`, also uses it as the `error_description` of the challenge. |

`jwtError.applyHeaders(response, options)` sets only the status, `WWW-Authenticate` and `Retry-After`. Write your own body after it.

## 🔗 Related Packages

- [@asterflow/cookie](https://www.npmjs.com/package/@asterflow/cookie) - `CookieParser` reads the token cookie
- [@asterflow/auth](https://www.npmjs.com/package/@asterflow/auth) - several kinds of credentials on top of this package
- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()`
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.jwt(...)` to `Method` via declaration merging
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - `request.jwt` is attached with `.extend()`
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - errors use the standard error body (`HttpErrorBody`)

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
