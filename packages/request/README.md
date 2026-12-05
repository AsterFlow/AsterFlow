<div align="center">

# @asterflow/request

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=packages%2Frequest&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/request?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Wraps the native request object of Bun or Node into one typed `AsterRequest`, so the rest of AsterFlow reads requests the same way regardless of runtime.

## 📦 Installation

`asterflow` installs this package. On its own:

```bash
bun add @asterflow/request@next
```

## ❓ How to use

The app creates one `AsterRequest` per request, on Bun and on Node.js alike, and hands it to the handler:

```ts
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'

const app = new AsterFlow().controller(new Method({ path: '/' }).type(Method.POST).handler(async ({ request, response }) => {
  return response.success({ path: request.getPath(), ip: request.getIp(), body: await request.getBody() })
}))

await app.listen({ port: 3000 })
await app.close()
```

| Member | Gives |
| --- | --- |
| `raw` | The native request, typed by runtime |
| `getMethod()` | Uppercase method |
| `getTarget()` | Target with the query: `/users?page=2` |
| `getPath()`, `getSearch()` | `/users`, `?page=2` (or `''`) |
| `getQuery(name)`, `getQueryAll(name)` | First decoded value (or `undefined`), all values |
| `url` | The parsed `url-ast` URL, created on first read |
| `getHeader(name)`, `getHeaders()` | One value, or every header with lowercase names. The object is shared: do not change it |
| `getHeaderAll(name)`, `getRawHeaders()` | One value per line received |
| `getIp()` | Address of the socket peer. It never reads `X-Forwarded-For` |
| `getOrigin()` | `https://example.com`, or `undefined` for an invalid host |
| `signal` | Aborts when the client leaves before the response ends |
| `locals` | Per-request storage for plugins |
| `extend(properties)` | The same request with extra typed properties |

On Bun the headers were already merged before the request arrives, so `getHeaderAll()` can only separate `Cookie` lines, and only when a value does not look like another cookie. To read cookies, split `getHeader('cookie')` at `;`.

## 📥 Read the body

`getBody()` reads the body once, parses it by `Content-Type` and keeps the result. The same bytes give the same value on every runtime:

| `Content-Type` | Value |
| --- | --- |
| any, with an empty body | `{}` |
| `application/json`, `application/*+json` | The JSON value |
| `application/x-www-form-urlencoded` | An object; repeated fields become arrays |
| anything else, or none | The text |

In an AsterFlow app the core calls `getBody()` before the middlewares and passes the validated value as `schema`. A body that cannot be read never reaches the handler.

### Errors

Every failure is a `BodyReadError`, with a `code` and the HTTP `status` that fits it:

| Class | `code` | `status` | When |
| --- | --- | --- | --- |
| `InvalidBodyError` | `INVALID_BODY` | 400 | Malformed JSON. The parser error is in `cause` |
| `BodyTooLargeError` | `BODY_TOO_LARGE` | 413 | More bytes than `limit` |
| `BodyTimeoutError` | `BODY_TIMEOUT` | 408 | Not received within `bodyTimeoutMs` |
| `BodyAbortedError` | `BODY_ABORTED` | 499 | The client left halfway |

```ts
import { BodyReadError } from '@asterflow/request'
import { Method } from '@asterflow/router'

export const echo = new Method({ path: '/echo' }).type(Method.POST).handler(async ({ request, response }) => {
  try {
    return response.success(await request.getBody())
  } catch (err) {
    if (BodyReadError.is(err)) return response.status(err.status).send(err.message)
    throw err
  }
})
```

## 📏 Limit the body

The default limit is 1 MiB, declared or chunked, on every runtime. Change it for the app:

```ts
import { AsterFlow } from 'asterflow'

const app = new AsterFlow({
  maxBodyBytes: 5 * 1024 * 1024, // Infinity: no limit
  body: { timeoutMs: 10_000 } // default 30 s; Infinity: no deadline
})
```

On Bun, a single request or stream that raises the limit above 128 MiB also needs `maxRequestBodySize` in `listen()`; the app option does not.

Or for one request:

- `request.limits = { ...request.limits, maxBodyBytes: 10 * 1024 * 1024 }`, before the body is read (in an `onRequest` hook, for example). Replace the object: every request of the app shares the original, which is frozen. It also holds `bodyTimeoutMs`, `drainCap`, `drainTimeoutMs` and `trustProxy`.
- `request.getBody({ maxBytes })` lowers the limit for this call. The others still get the body: a plugin that only wants small bodies does not take it from the handler. The exception is an app with `maxBodyBytes: Infinity` and a chunked body: the read itself stops at `maxBytes`, so every call rejects.
- `request.getBodyStream({ maxBytes })` replaces the limit for this stream, up or down.

A limit that is not a number from 0 or `Infinity` (`NaN`, `'10mb'`) throws a `TypeError`: in the constructor of the app, when `request.limits` is assigned and in the call that receives `maxBytes`.

### What happens to the rest of a refused upload

| Option | Default | Meaning |
| --- | --- | --- |
| `body.drainCap` | 0 on Bun, 64 KiB on the others | Bytes read and discarded, so that a client that only reads after writing gets its 413 |
| `body.drainTimeoutMs` | 1000 | Longest time spent on it |

Past the cap the connection is closed, after the response was sent.

## 🌊 Stream the body

`getBodyStream()` gives the raw bytes as a `ReadableStream<Uint8Array>`, read on demand. In an app, mark the route with `rawBody`, or the core reads the body first:

```ts
import { Method, RouteInspector } from '@asterflow/router'

export default RouteInspector
  .extend(new Method({ path: '/upload' }).type('post'), { rawBody: true })
  .handler(async ({ request, response }) => {
    let size = 0
    const body = request.getBodyStream({ maxBytes: 100 * 1024 * 1024 })
    if (body) for await (const chunk of body) size += chunk.byteLength
    return response.success({ size })
  })
```

- After `getBody()`, the stream replays the bytes.
- After `getBodyStream()`, `getBody()` rejects: the bytes belong to the stream.
- It is `null` when something else read the body from the native request.
- Over the limit, or when the client leaves, the stream fails with a `BodyReadError`. Let it out of the handler and the app answers 413, as for `getBody()`.
- Cancelling it keeps the connection usable, so you can still answer.

## 🌐 Behind a proxy

`getOrigin()` uses the `Host` header and the socket protocol. Only behind a proxy that overwrites the forwarding headers, call `getOrigin({ trustProxy: true })` (or create the app with `new AsterFlow({ trustProxy: true })`). It then uses `Forwarded`, or else `X-Forwarded-Proto` and `X-Forwarded-Host`.

## 🧩 For plugin authors

Declare what the plugin keeps on the request:

```ts
import '@asterflow/request'

declare module '@asterflow/request' {
  interface RequestLocals { startedAt?: number }
}
```

`AnyAsterRequest` is the request of any runtime. `request.bodyState` is `unread`, `reading`, `read` or `streamed`.

`new AsterRequest(raw, base)` wraps any other source: `base` is a `RequestAbstract` with `getBody`, `getHeaders`, `getMethod` and `getTarget`. The remaining members are optional.

## ⬆️ Upgrading

See the [migration guide](../../docs/migration/2.x-to-3.0.md) for what changed from 2.x.

## 🔗 Related packages

- [asterflow](https://www.npmjs.com/package/asterflow): the framework
- [asterflow](https://www.npmjs.com/package/asterflow): creates the requests on Bun and Node.js
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response): the other half
- [@asterflow/multipart](https://www.npmjs.com/package/@asterflow/multipart): file uploads

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
