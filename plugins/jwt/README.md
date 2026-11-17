<div align="center">

# @asterflow/jwt

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fjwt&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/jwt?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Signs and verifies JSON Web Tokens with WebCrypto and no extra dependencies. It also adds a `.jwt()` route guard that reads the Bearer token, checks it, and puts the verified payload on `request.jwt` with its type.

## 📦 Installation

```bash
bun install @asterflow/jwt
```

Register the plugin on an AsterFlow app:

```ts
import { AsterFlow } from 'asterflow'
import { jwtPlugin } from '@asterflow/jwt'

const app = new AsterFlow()
  .use(jwtPlugin, { secret: process.env.JWT_SECRET, sign: { expiresIn: '15m', issuer: 'my-api' } })

const token = await app.jwt.sign({ sub: user.id, scope: 'read:me' })
```

### ✨ Features

- **Every common JWS algorithm**: HS256/384/512, RS256/384/512, PS256/384/512, ES256/384/512 (raw `R||S` signatures, RFC 7518 §3.4) and EdDSA/Ed25519 (RFC 8037 / RFC 9864). Everything runs on `crypto.subtle`, which works the same on Node and Bun.
- **Keys from any source**: a secret string or bytes, PEM (`PUBLIC KEY` SPKI / `PRIVATE KEY` PKCS8), JWK, or a `CryptoKey`. Each `JWTKey` is bound to a single algorithm, and its type, curve and size are checked when it is imported. A bad key makes `listen()` fail; you don't find out on the first request.
- **Safe by default (RFC 8725)**:
  - `none` is never accepted, and the algorithm allowlist is tied to the configured keys, so HS256 cannot be checked against an RSA public key (alg confusion).
  - `exp` is required, and tokens longer than 8192 bytes are rejected before they are decoded.
  - A token that carries `aud` is rejected when no `verify.audience` is configured (RFC 7519 §4.1.3), so a token issued for another service is not replayed here. Set `verify.strictAudience: false` only for legacy issuers.
  - `sign()` refuses registered claims of the wrong type (`exp: 'soon'`, `aud: 5`) with `PAYLOAD_INVALID`, instead of producing a token that `verify()` would always reject.
  - A wrong `algorithm` fails at boot: `{ secret, algorithm: 'RS256' }` or an `algorithm` that no signing key is bound to throws `KEY_ALG_MISMATCH`.
  - `zip`, nested JWTs, `b64: false` and unknown `crit` entries are refused, and `jku`/`x5u`/`jwk` are never followed.
- **Claim validation**: `exp`, `nbf`, `iat`/`maxAge`, `iss`, `aud`, `sub`, `typ` (`at+jwt`), `requiredClaims`, `clockTolerance` and an `isRevoked` hook.
- **JWKS (RFC 7517)**: a local set, or a remote URL that is cached for 10 minutes. Only public signing keys are used: `oct` entries or any private member (`d`, `k`, `p`...) are ignored, and HMAC tokens never consult the JWKS. Remote lookups share one request while it is in flight, wait 30 s (`cooldown`) before fetching again for an unknown `kid` or after a failed fetch, time out after 5 s (body included), refuse redirects, and cap the body at 512 KiB (`maxBytes`) and 100 keys (`maxKeys`). A failed refresh keeps the old keys for at most `maxStale` (24 h) past `cacheMaxAge`. A token without `kid` tries up to 5 matching keys, and a token whose key is not among the static keys falls back to the JWKS.
- **Route guard (RFC 6750)**: the token is read from `Authorization: Bearer` (or from a cookie if you enable one). Failures answer `401` with a `WWW-Authenticate: Bearer` challenge, `400` for `invalid_request` and `403` for `insufficient_scope`. If the JWKS endpoint is down, the answer is `503` with `Retry-After: 30`.
- **Fails at boot**: a bad key, or routes with `.jwt()` and no verification key (`secret`, `publicKey`, `privateKey`, `keys` or `jwks`), make `listen()` reject with `KEY_INVALID` instead of answering 401 to every request.
- **No leaks**: the response only ever carries a broad public code with a fixed message. The exact reason goes to `logger.debug`, and the token is never logged.

## ❓ How to Use

Protect a route with `.jwt()`. Inside the handler, `request.jwt` is the verified payload and is never `undefined`:

```ts
import { Method } from '@asterflow/router'

export default new Method({ path: '/me' })
  .jwt({ scopes: ['read:me'] })
  .handler(({ request, response }) => response.success({ id: request.jwt.sub }))
```

Route options:

```ts
new Method({ path: '/feed' }).jwt({
  optional: true,                          // no token -> handler runs with request.jwt undefined (invalid token is still 401)
  scopes: ['feed:read'],                   // all required; checked against `scope` (string or array) and `scp`
  authorize: (payload) => payload.role === 'admin', // false (or a throw) -> 403
  verify: { audience: 'feed-service' },    // per-route verify overrides
  cookie: false                            // per-route cookie override
})
```

Type the payload once for the whole app by augmenting `JWTRegister`. To type a single route, pass a generic: `.jwt<Claims>()` gives `request.jwt: Claims`, and `.jwt<Claims>({ optional: true })` gives `Claims | undefined` (a non-literal `optional: boolean` also gives `Claims | undefined`):

```ts
declare module '@asterflow/jwt' {
  interface JWTRegister { payload: { sub: string, role: 'admin' | 'user', scope: string } }
}
```

Asymmetric keys and a remote JWKS:

```ts
app.use(jwtPlugin, { privateKey: process.env.JWT_PRIVATE_PEM, algorithm: 'ES256', sign: { kid: '2026-11' } })

app.use(jwtPlugin, {
  jwks: 'https://issuer.example.com/.well-known/jwks.json',
  verify: { issuer: 'https://issuer.example.com/', audience: 'my-api', typ: 'at+jwt' }
})
```

The library works on its own too:

```ts
import { JWT, JWTKey, JWTError } from '@asterflow/jwt'

const jwt = new JWT({ keys: [await JWTKey.fromJWK(myJwk, 'EdDSA')] })
await jwt.algorithms() // allowlist derived from the imported keys
try {
  const { payload, header } = await jwt.verify(token, { maxAge: '1h' })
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

> **Handler `plugins`**: AsterFlow merges every plugin's config into the single `plugins` object that handlers receive. Two consequences: `secret` is visible there (never send `plugins` back to a client), and top-level keys such as `secret`, `cookie`, `verify`, `sign`, `keys` and `algorithm` can be overwritten in that object by another plugin that uses the same names (for example session or csrf). The guard and `app.jwt` read the jwt plugin's own context, so they are not affected; use `app.jwt` (or `plugins.jwt`, the `JWT` instance) instead of reading raw config keys from `plugins`.

### Reusing the building blocks in a custom auth layer

`BearerToken`, `JWTError` and `AuthChallenge` are public, so another auth layer (e.g. `@asterflow/auth`) can reuse the parser, the safe error mapping and the challenge builder:

```ts
import { AuthChallenge, BearerToken, JWTError } from '@asterflow/jwt'

// Header-only parser (RFC 6750 §2.1): undefined when absent or another scheme,
// throws JWTError INVALID_REQUEST for a malformed Bearer credential.
const token = BearerToken.fromAuthorization(request.getHeaders().authorization)

// Safe public view: never includes error.message.
const { status, publicCode, message } = JWTError.from(error).toPublic()

// Any scheme; every value is a quoted-string (RFC 9110 §5.6.4), undefined params are skipped,
// invalid scheme/param names throw TypeError.
AuthChallenge.build('DPoP', { realm: 'shop', algs: 'ES256' }) // DPoP realm="shop", algs="ES256"
AuthChallenge.quote('a"b') // a\"b
AuthChallenge.isSafe(value) // false for empty/blank or any control char except HTAB

// Token68 form (RFC 9110 §11.2): AuthChallenge.token68('Negotiate', 'YII...==')
// quote() keeps HTAB, strips other controls and escapes \ and ".
// Precomputed challenge(s) replace the generated Bearer one on 400/401 and on 403 insufficient_scope only
// (RFC 6750 §3.1; never on 503/500). Empty values or values with CR/LF/NUL are ignored (Bearer fallback).
jwtError.toResponse(response, { realm: 'shop', challenge: [AuthChallenge.build('Basic', { realm: 'shop' }), 'Bearer realm="shop"'] })
```

#### Delegating from another auth layer (no body written twice)

```ts
import { AuthChallenge, JWTError } from '@asterflow/jwt'

// Scheme-generic Authorization parser (RFC 9110 §11.4): `<scheme> 1*SP token68`.
// undefined when absent or another scheme (case-insensitive); malformed credential of that scheme
// (empty, TAB, inner space, comma-joined duplicates, CR/LF, > AuthChallenge.MAX_LENGTH) throws
// JWTError INVALID_REQUEST; an invalid scheme argument throws TypeError.
// Only SP (one or more) is accepted between the scheme and the credential (RFC 9110 §11.4); a TAB throws.
// The scheme match is case-insensitive in ASCII only.
const basic = AuthChallenge.parse('Basic', request.getHeaders().authorization)
// BearerToken.fromAuthorization(value) is AuthChallenge.parse('Bearer', value).

// No WWW-Authenticate at all: `challenge: false` or `[]` (400/401/403). On a 401 this breaks
// RFC 9110 §15.5.2 (a 401 MUST carry a challenge) — use it only when that is your choice.
jwtError.toResponse(response, { realm: 'shop', challenge: false })
// An empty or unsafe custom challenge ('', [''], CR/LF/NUL) is a configuration error: toResponse /
// applyHeaders throw JWTError INTERNAL before writing status or headers, only for statuses that use
// the challenge (400, 401, 403 insufficient_scope); 503/500 ignore it and keep their status. There is no silent Bearer
// substitute (RFC 9110 §11.6.1: the challenge must name a scheme the resource supports).

// 503: `retryAfter` sets Retry-After in seconds (default 30). `false` writes nothing and keeps a
// Retry-After set earlier (e.g. by rate-limit); a number outside delay-seconds (safe integer >= 0)
// is omitted as well.
jwtError.toResponse(response, { realm: 'shop', retryAfter: false })

// `publicCode` accepts the caller's own codes (generic, defaults to JWTPublicCode); controls are stripped.
jwtError.toResponse(response, { realm: 'shop', publicCode: 'UNAVAILABLE', message: 'Login service down' })
// `describe: true` only has an effect together with `message`.

// Status + WWW-Authenticate/Retry-After only, no body and no flush: write your own body afterwards.
jwtError.applyHeaders(response, { realm: 'shop' })
return response.send(myBody)

// Or keep errorBody but override the public code/message (control characters are stripped).
// `describe: true` also uses the message as the Bearer `error_description`.
jwtError.toResponse(response, { realm: 'shop', publicCode: 'TOKEN_INVALID', message: 'Session ended', describe: true })
```

## 🔗 Related Packages

- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()`
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.jwt(...)` to `Method` via declaration merging
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - `request.jwt` is attached with `.extend()`
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - errors use the standard `errorBody` shape

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
