<div align="center">

# @asterflow/session

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fsession&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/session?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Server-side sessions for AsterFlow: a signed, opaque session ID in a cookie, data in a pluggable async store, lazy loading, idle and absolute timeouts, and ID regeneration against session fixation.

## 📦 Installation

```bash
bun add @asterflow/session@next
```

Register the plugin on an AsterFlow app. It needs secrets: its own `secrets`, or those of `cookiePlugin` when that plugin is registered (see [With @asterflow/cookie](#with-asterflowcookie)). With neither, `listen()` fails with `SECRET_MISSING` (the presence of another plugin cannot be typed, so this is a runtime check).

```ts
import { AsterFlow } from 'asterflow'
import { sessionPlugin } from '@asterflow/session'

export const app = new AsterFlow()
  .use(sessionPlugin, {
    secrets: [process.env.SESSION_SECRET!], // at least 32 bytes; [0] signs, all verify (rotation)
    cookieName: '__Host-sid',
    cookie: { secure: true, sameSite: 'lax' },
    idleTimeout: 30 * 60,     // seconds
    absoluteTimeout: 8 * 3600 // seconds, 0 disables
  })
```

### ✨ Features

- **Lazy** - the store is only read when a handler calls `await request.session()`; routes that never touch the session cost nothing and send no cookie.
- **Saved only when needed** - `set`/`delete`/`assign` mark the session as modified; unmodified sessions are not written back (`rolling: true` or `session.touch()` refresh the TTL and cookie instead). Responses with a 5xx status are not saved unless `saveOnError: true`.
- **Signed, opaque IDs** - 256-bit CSPRNG IDs, HMAC-SHA256 signed with `CookieSigner` from `@asterflow/cookie`; an old secret still verifies and the cookie is re-emitted with the primary one.
- **Fixation-safe** - an ID the store does not know is never adopted; `session.regenerate()` rotates the ID on login and destroys the old one.
- **Ended means ended** - a request that was already running when another one logged out or regenerated the ID cannot bring the old session back, and sends no cookie for it.
- **Timeouts enforced on the server** - idle (`idleTimeout`, also the cookie `Max-Age` and store TTL; reads count as activity: once half the window has passed the store is touched and the cookie re-sent, even without `rolling`) and absolute (`absoluteTimeout`, never extended by `rolling` or `regenerate()`; `Max-Age` is capped by the time left).
- **Hardened** - invalid/unknown/expired cookies are cleared in the browser; IDs are format-checked before reaching the store; `__proto__`/`constructor`/`prototype` keys never enter the data; a warning is logged when the cookie is not `Secure`.
- **Pluggable stores** - any object with async `get`/`set`/`destroy`/`touch` (and optional `close`); the bundled `MemoryStore` is bounded (`maxEntries`, LRU) with an unref'd TTL sweep.
- **Every response** - the session is persisted in an `onSend` hook registered with `{ final: true }`, so it runs after every other `onSend` and its `Set-Cookie` lands on the response actually sent, even when another hook replaced it or threw (the fallback 500, which follows `saveOnError`); per-request state lives in `request.locals.session`; with `cookiePlugin` registered, its line goes through that plugin's scope map (see below).

### With @asterflow/cookie

The session works standalone, and integrates with `cookiePlugin` when both are registered (in any order):

- **Shared secrets** - without its own `secrets`, the session signs and verifies the ID with the cookie plugin's signer (`CookieState.for(instance)`, resolved in a `beforeInitialize` hook). Its own `secrets` always win.
- **Shared defaults** - the cookie plugin `defaults` (for example `secure`, `domain`) sit under the session `cookie` options; the session options win, and `maxAge`/`expires` always come from the session timeouts.
- **One line per scope** - the session's `Set-Cookie` is written with `response.setCookieLine`, so a `response.cookie('sid', ...)` or `response.clearCookie('sid')` on the same name + Domain + Path is replaced instead of producing a second, conflicting line; it also appears in `response.getSetCookies()`.

```ts
import { cookiePlugin } from '@asterflow/cookie'
import { sessionPlugin } from '@asterflow/session'
import { AsterFlow } from 'asterflow'

export const app = new AsterFlow()
  .use(cookiePlugin, { secrets: [process.env.COOKIE_SECRET!], defaults: { secure: true } })
  .use(sessionPlugin, { cookieName: '__Host-sid' }) // reuses the cookie secrets and `Secure`
```

Standalone (no `cookiePlugin`), the session uses its own `secrets` and writes its line with the core `response.appendCookie`.

## ❓ How to Use

Type the data once with declaration merging (the only source of the data type: `request.session()` returns `Session<SessionData>` and `store` must be a `SessionStore<SessionData>`):

```ts
import '@asterflow/session'

declare module '@asterflow/session' {
  interface SessionData {
    userId?: string
    cart?: string[]
  }
}
```

Then use it in handlers:

```ts
// routes/login.ts
import '@asterflow/session'
import { Method } from '@asterflow/router'

// With @asterflow/fs the path comes from the file
export default new Method().type(Method.POST).handler(async ({ request, response }) => {
  const session = await request.session()
  session.regenerate() // new ID after a privilege change (OWASP); applied to the store at the end of the request
  session.set('userId', 'u_123')
  return response.success({ ok: true })
})
```

```ts
// routes/logout.ts
import '@asterflow/session'
import { Method } from '@asterflow/router'

export default new Method().type(Method.POST).handler(async ({ request, response }) => {
  ;(await request.session()).destroy() // removed from the store and cookie cleared at the end of the request
  return response.success({ ok: true })
})
```

Nested mutations (`session.get('cart')!.push(id)`) are not detected: call `session.markModified()` or `set` the new value. `session.data` is a frozen shallow copy.

`regenerate()` and `destroy()` are synchronous: they only record the change, and the store is updated in `onSend`. `regenerate({ keep: false })` also clears the data; `regenerate({ resetAbsolute: true })` starts a new absolute window (by default the original `createdAt` is kept). If the request then ends with a 5xx (and `saveOnError` is off), the old ID is already destroyed and the new one is not saved, so the session ends: this is the fail-safe choice recommended by the OWASP Session Management Cheat Sheet.

| Option | Default | Description |
| --- | --- | --- |
| `secrets` | required without `cookiePlugin` | `string` or list; `[0]` signs, all verify; defaults to the cookie plugin's |
| `allowWeakSecrets` | `false` | Accepts secrets under 32 bytes, with a warning. For local use and tests only |
| `store` | `new MemoryStore()` | Any `SessionStore` |
| `cookieName` | `'sid'` | Use `__Host-sid` in production (needs `secure: true`) |
| `cookie` | `Path=/; HttpOnly; SameSite=Lax` | Cookie attributes (no `maxAge`/`expires`) |
| `idleTimeout` | `1800` | Seconds; Max-Age and store TTL |
| `absoluteTimeout` | `86400` | Seconds since creation; `0` disables |
| `rolling` | `false` | Refresh cookie and TTL on every response that loaded the session |
| `saveUninitialized` | `false` | Persist new sessions without data. Every cookieless client then creates a store entry (with a full `MemoryStore` this evicts real sessions) |
| `saveOnError` | `false` | Also persist when the response is 5xx (stale IDs are always removed) |
| `generateId` | `SessionIdGenerator.generate` | Custom ID generator |
| `validateId` | `SessionIdGenerator.isValid` (`isToken` with a custom `generateId`) | Checks the unsigned ID before `store.get` |

### Custom store

```ts
// redis-store.ts
import type { SessionRecord, SessionSetOptions, SessionStore } from '@asterflow/session'

/** The commands used here; a connected client of the `redis` package has them. */
export interface RedisClient {
  get(key: string): Promise<string | null>
  set(key: string, value: string, options: { EX: number, XX?: true }): Promise<string | null>
  expire(key: string, seconds: number): Promise<unknown>
  del(key: string): Promise<unknown>
}

export class RedisStore implements SessionStore {
  constructor(private readonly redis: RedisClient) {}
  async get(id: string) {
    const raw = await this.redis.get(`sess:${id}`)
    return raw ? (JSON.parse(raw) as SessionRecord) : undefined
  }
  // ttl is in SECONDS (already capped by absoluteTimeout): use it as the key expiry.
  // create: false updates a session only if it still exists (XX): a logout is never undone.
  // Returns whether the record was written.
  async set(id: string, record: SessionRecord, ttl: number, { create }: SessionSetOptions) {
    const reply = await this.redis.set(`sess:${id}`, JSON.stringify(record), create ? { EX: ttl } : { EX: ttl, XX: true })
    return reply === 'OK'
  }
  // Extends the expiry without rewriting the data. Returns whether the session exists.
  async touch(id: string, _record: SessionRecord, ttl: number) {
    return Boolean(await this.redis.expire(`sess:${id}`, ttl))
  }
  async destroy(id: string) {
    await this.redis.del(`sess:${id}`)
  }
  // Optional: called from the app's onClose.
  async close() {}
}
```

The store owns the idle timeout: a session is alive while its key exists, so the expiry in seconds is all `touch` has to renew. The plugin checks only the absolute deadline in the record.

The check and the write of `set` with `create: false` must be one atomic operation (`XX` in Redis, `UPDATE ... WHERE id = ?` in SQL). A `get` followed by a `set` leaves a gap in which a logout is undone.

Check your store in its own test suite. `SessionStoreCheck.run()` works with any test runner, takes about 2 seconds (it waits for a real expiry) and throws an `AggregateError` with one message per broken rule:

```ts no-run
import { SessionStoreCheck } from '@asterflow/session'
import { test } from 'bun:test'
import { RedisStore, type RedisClient } from './redis-store'

declare const redis: RedisClient // connected to a test database

test('RedisStore follows the session store contract', () => SessionStoreCheck.run(new RedisStore(redis)))
```

`get` must return `undefined` for unknown IDs (never create one): the plugin never adopts an ID the store does not know. Records parsed from JSON are copied into a null-prototype object, so `__proto__` keys are dropped.

### MemoryStore options

| Option | Default | Description |
| --- | --- | --- |
| `maxEntries` | `10_000` | Upper bound. When full, expired entries are swept first, then the least recently written/touched one is evicted. Pre-auth routes that write the session (or `saveUninitialized: true`) let unauthenticated clients push real sessions out: size it accordingly or use an external store |
| `cleanupInterval` | `60_000` | Milliseconds between sweeps of expired entries (unref'd timer); `0` disables |

`MemoryStore` lives in one process only: use a shared store (Redis, a database) when running several instances. Store errors become a standard 500 response without a session cookie.

### Errors

`SessionError` has a stable `code`:

| Code | When |
| --- | --- |
| `SECRET_MISSING` | no `secrets` in the session nor in `cookiePlugin` (`listen()` fails) |
| `INVALID_OPTION` | Invalid `idleTimeout`/`absoluteTimeout`, or a `store` without `get`, `set`, `touch` or `destroy` (`listen()` fails) |
| `STATE_MISSING` | `request.session()` before `listen()` finished |
| `DESTROYED` | Writing to a session after `destroy()` |

On an app without `sessionPlugin` there is no `request.session`: calling it is a plain `TypeError`.

### Reading the plugin config

`sessionPlugin` is created with `Plugin.create({ name: 'session', flatten: false })`: its config (`secrets`, `cookie`, ...) is **not** merged into the handler's flattened `plugins` object, so it never collides with the same keys of `@asterflow/cookie` or `@asterflow/csrf`. Registration is unchanged (`app.use(sessionPlugin, { ... })`); read the resolved config with `app.plugin(sessionPlugin)` (or `app.plugin('session')`), never `plugins.secrets`/`plugins.cookie`.

Short secrets fail `listen()` with a `CookieError` whose code is `SECRET_TOO_SHORT`.

### Concurrent requests

- Two requests that write the same session at the same time: the last write wins.
- A request that overlaps a logout or a `regenerate()`: its changes are dropped.
- `regenerate()` always creates the new session, because a login must work even when the previous session has just expired. A request that regenerates while another one logs out therefore keeps its new session. To end every session of a user, keep a version number in the user record and compare it in your handlers.
- `session.isPersistent` is `false` while the next request would not find the session: it is new, nothing was written to it, and `saveUninitialized` is off.

## 🔗 Related Packages

- [@asterflow/cookie](https://www.npmjs.com/package/@asterflow/cookie) - signing, parsing and serializing of the session cookie
- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()` and per-app mixins
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - adds `request.session()`
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - appends the session `Set-Cookie` when the response is serialized

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
