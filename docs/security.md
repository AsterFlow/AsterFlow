# Security defaults

What is on without configuration, and what you still have to turn on.

## Always on

- **Bodies are limited.** A request body over 1 MiB answers 413, and a slow one answers 408. See [limits](limits.md).
- **Nothing the client sent is echoed** by a validation error: an issue has a path, a message and a code.
- **Errors do not leak.** The reason of a 500 is in the body only when `NODE_ENV` is `development` or `test`.
- **Guards are not skipped.** The middlewares of a route also protect it when a plugin answers it, and `listen()` fails where a guard cannot run.
- **Proxy headers are not trusted.** `Forwarded` and `X-Forwarded-*` are ignored until you set `trustProxy` in the application, in the rate limiter or in the proxy. Do it only behind a proxy that rewrites them.
- **Cookie attributes are checked.** `response.setCookie` throws for a value or a combination of attributes that a browser would misread.
- **Keys are checked at startup.** `jwt`, `auth`, `cookie`, `csrf` and `session` make `listen()` fail when a secret is missing or invalid. The secrets of `cookie`, `session` and `csrf` need at least 32 bytes.

## On once you register the plugin

| Plugin | Default |
| --- | --- |
| `helmet` | the 13 headers of helmet 8, with a restrictive CSP |
| `cors` | `credentials: true` with any origin is refused at startup |
| `jwt` | `none` is never accepted, the algorithm is bound to the key, `exp` is required |
| `auth` | a strategy that returns `null`, `undefined` or `false` as the user is a failure, never an anonymous success |
| `cookie` | `HttpOnly`, `SameSite=Lax` and `Path=/` |
| `session` | the ID is signed, an unknown ID is never adopted and a deleted session is not recreated by a late write. Idle time is enforced by the store |
| `csrf` | signed token in a `__Host-` cookie, plus the Fetch Metadata and `Origin` checks |
| `websocket` | only same-origin handshakes |
| `http-proxy` | the TLS certificate is checked against the target host, the client `Host` is kept, and a target computed per request needs `allowedHosts` |
| `static` | files outside the folder, dotfiles and symbolic links that leave it are not served |
| `multipart` | finite limits for the body, the files and the fields |

## Your part

- Register `helmet`, `cors` and `rate-limit`: none of them is added for you.
- Set `secure: true` on cookies in production. It is not the default, so that plain HTTP works in development.
- Call `session.regenerate()` after a login.
- Keep secrets out of the code. The CLI generates `src/lib/env.ts`, which refuses a missing secret and the placeholder of `.env.example`.
- Use a shared store (Redis or similar) for `session` and `rate-limit` when there is more than one process. The built-in stores live in memory.
- Turn the API reference off, or protect it, if it should not be public: `openapiPlugin` has `enabled` and `authorize`.

## Reporting a vulnerability

Use a private report in the *Security* tab of the [repository](https://github.com/AsterFlow/AsterFlow/security), not a public issue.
