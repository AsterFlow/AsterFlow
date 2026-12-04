<div align="center">

# @asterflow/adapter

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=packages%2Fadapter&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/adapter?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Wires a runtime's native server (Bun.serve, Node's `http`, Express, Fastify) into AsterFlow, converting native requests to `Request` and sending back `AsterResponse` the same way regardless of runtime.

## 📦 Installation

```bash
bun add @asterflow/adapter@next
```

`express` and `fastify` are optional peers: install one only to use its adapter. The package never imports them at runtime.

### ✨ Features

- **`adapters`** - a ready-made `Adapter` instance for each runtime: `adapters.bun`, `adapters.node`, `adapters.express`, `adapters.fastify`
- **`Runtime`** - the enum (`Bun`, `Node`, `Express`, `Fastify`) that types requests, listen arguments, and adapters to their runtime
- **`Adapter`** - a small class holding a `runtime`, a `listen(...)` function typed to that runtime's native `listen`/`serve` signature, and an `onRequest` hook that AsterFlow assigns to route native requests into its handler
- **Request conversion per runtime** - each adapter calls the matching `create*Request` factory from `@asterflow/request` (`createBunRequest`, `createNodeRequest`, `createExpressRequest`, `createFastifyRequest`) before handing the request to `onRequest`
- **Fallback response** - if `listen()` is called before `onRequest` is set, every adapter responds with a 500 instead of crashing
- **Native server and lifecycle** - after `listen()`, `adapter.server` is the runtime's server (`http.Server` for Node/Express/Fastify, `Bun.Server` for Bun) and `adapter.close({ force? })` stops it
- **Upgrade / WebSocket hooks** - `adapter.onUpgrade(handler)` and `adapter.upgrades` let a plugin take over HTTP upgrade requests on every runtime
- **`onSend`** - a per-app callback that sees every outgoing response (route, 404, short-circuit, 422, thrown errors, adapter errors) right before it is sent; the core wires it to the plugins' `onSend` hooks
- **Error-to-response conversion** - `Adapter.dispatch` turns a thrown value (an `Error`, an already-built `AsterResponse`, or anything else) into the standard JSON 500, built with the app's effective `AsterResponse` class (mixins apply), instead of hanging the connection

## ❓ How to Use

Pick an adapter and pass it as the `driver` when creating an AsterFlow app — everything else (routes, `.listen()`) stays the same:

```ts
import { AsterFlow } from 'asterflow'
import { adapters } from '@asterflow/adapter'

const app = new AsterFlow({ driver: adapters.bun }) // or adapters.node

await app.listen({ port: 3000 })
```

Express and Fastify need their own instance passed through `listen`, since AsterFlow mounts itself on it rather than starting its own server:

```ts
import { AsterFlow } from 'asterflow'
import { adapters } from '@asterflow/adapter'
import express from 'express'

const app = new AsterFlow({ driver: adapters.express })

await app.listen(express(), 3000)
```

```ts
import { AsterFlow } from 'asterflow'
import { adapters } from '@asterflow/adapter'
import fastify from 'fastify'

const app = new AsterFlow({ driver: adapters.fastify })

await app.listen(fastify(), { port: 3000 })
```

`listen()` behaves the same on the four adapters: it resolves when the server accepts connections and rejects when it cannot start (port in use, second `listen()` without `close()`). The optional callback is called in both cases, before the promise settles.

## 🔌 Server, close and upgrades

Every app gets its own driver (cloned from the `adapters.*` singleton), so `server`, `handle`, `upgrades` and `onSend` are per app: closing one app never stops another.

```ts
const app = new AsterFlow({ driver: adapters.node })
await app.listen({ port: 3000 })

app.driver.server // http.Server (Bun.Server with adapters.bun); undefined before listen and after close
await app.close() // plugin beforeClose -> driver.close() -> plugin onClose
await app.close({ force: true }) // also drops in-flight requests, keep-alive and upgraded sockets
```

`close()` without `force` waits for in-flight requests and open WebSockets, up to `graceMs`; a WebSocket plugin should close its sockets in `beforeClose`. On Node, Express and Fastify, responses sent while closing carry `Connection: close` and keep-alive connections are dropped as they become idle, so a client that reuses its connection does not hold the shutdown.

- **Grace period** - `close({ graceMs })` bounds the graceful close: after it, the remaining connections (in-flight requests, SSE, slow downloads, WebSockets) are closed as with `force`. The default is **3000 ms** on every adapter (Bun waits at most 1000 ms more for handlers that never settle). Pass a larger value, or `Infinity` to wait without a limit, when your requests take longer.
- `adapter.close()` clears `handle` only after the server stopped. If stopping fails, the promise rejects, `handle` stays set and `close()` can be retried. Concurrent calls share one promise (`adapter.closing`).

### On Express and Fastify

AsterFlow reads and parses the body itself, with the same parser as on Node and Bun, so `getBody()` and `getBodyStream()` need no configuration there.

- **Express** - mounted with `app.use()`, after the middlewares you added before `listen()`. If one of them parsed the body (`express.json()`), AsterFlow uses its result and `getBodyStream()` is `null`. An error raised by an earlier middleware that no error handler of yours took is answered in the AsterFlow format (a malformed body is 400 `INVALID_BODY`, above the parser's `limit` is 413 `PAYLOAD_TOO_LARGE`) and goes through `onSend` and `onFinal`. `X-Powered-By` is disabled.
- **Fastify** - mounted as `'*'` in its own encapsulated scope: the content-type parsers and the error handler of your instance keep working for your Fastify routes and do not run for the AsterFlow ones. Your hooks (`onRequest`, `preHandler`...) still run; their errors go to your error handler. A URL that Fastify cannot decode (`GET /%`) is answered by Fastify (400 `FST_ERR_BAD_URL`) before any plugin runs: change that with the `frameworkErrors` option of `fastify()`. Fastify also answers 404 by itself to methods it does not know (`PROPFIND`...), even with an `'all'` route: add them before `listen()` with `instance.addHttpMethod('PROPFIND', { hasBody: true })`. A failing stream never reaches your error handler before the headers: AsterFlow answers it (see below).

### Streams that fail

The answer is the same on the four adapters. The headers are sent with the first chunk, except for `text/event-stream` and `stream(source, { immediate: true })` on Node, Express and Fastify (not on Bun, see `@asterflow/response`), which send them at once:

- A source that fails before it (a missing file, a refused query, a chunk that is neither text nor bytes) is logged and answers the standard 500, through `onSend`.
- A later failure is logged and cuts the connection, so the client does not take the body as complete.
- A client that leaves releases the source, also while the first chunk is pending.

### Upgrade handlers

`adapter.onUpgrade(handler)` registers a handler and returns a function that removes it. Handlers run in order and the first one that returns `true` owns the request.

- **Node / Express / Fastify** - the context is `{ runtime, request, raw: IncomingMessage, socket, head, server }`. The `'upgrade'` listener is only attached to the `http.Server` when a handler exists (also when the first one is added after `listen()`), so apps without WebSockets keep Node's default behaviour. An upgrade no handler claims gets a raw `HTTP/1.1 426 Upgrade Required` with `Connection: close`; one whose handler throws has its socket destroyed. A client that drops the connection while a handler is still pending is logged at debug level; the handler should check `socket.destroyed` after it awaits. Difference from Bun: there an unclaimed upgrade falls through to normal routing. On Node versions with the `shouldUpgradeCallback` server option (24.9+), the Node adapter (not Express/Fastify, which create their own server) uses it so `Upgrade: h2c` (sent by `curl --http2` on plain HTTP) and any upgrade while no handler is registered go through normal routing as well.
- **Bun** - the context is `{ runtime, request, raw: Request, server }`; the handler calls `server.upgrade(raw, { data })` and **must return its boolean result** (returning `true` when the upgrade did not happen leaves Bun without a response). If a handler returns `true` while no Bun websocket handler is registered, the upgrade cannot have happened: the adapter logs an error and routes the request normally. Bun needs the socket handlers in `Bun.serve({ websocket })`: register them with `adapter.upgrades.setBunWebSocket({ open, message, close })` before `listen()` (for example in the plugin's `beforeInitialize`). A registration after `listen()` reloads the server; passing `websocket` to `listen()` as well is a conflict and `listen()` rejects. A declined upgrade falls through to normal routing, so a route can answer `426`.

```ts
Plugin.create({ name: 'ws' }).on('beforeInitialize', ({ instance }) => {
  instance.driver.upgrades.setBunWebSocket({ message: (ws, message) => ws.send(message) })
  instance.driver.onUpgrade(({ raw, server }) => server.upgrade(raw, { data: {} }))
})
```

`request` is built with the app's effective `Request` class (mixins apply). `close`, `upgrade` and `dispatch` are prototype methods, so plugin mixins on `Adapter` can wrap them.

## Writing an adapter

`adapter.dispatch(request, send, refusal?)` is the whole request lifecycle: `onRequest`, `onSend`, your native `send` and `onFinal`. It never rejects.

- `onSend(request, response)` is the last step before sending, for every response. The core wires it to the `onSend` hooks.
- `onFinal(request, response, error?)` runs once per request, after sending, with the response that was sent. Its errors are logged.
- `send(response, request)` gets the request too: pass it to `response.toResponse(options, request)`, which then waits for the first chunk of a stream.
- `refusal` is a response already decided by the host framework: `onRequest` is skipped, `onSend` and `onFinal` still run.
- `adapter.limits` (`maxBodyBytes`, `drainCap`, `drainTimeoutMs`, `bodyTimeoutMs`, `trustProxy`) becomes `request.limits`, by reference. A value the request already has wins, and what is left out keeps the default of `@asterflow/request` (1 MiB for `maxBodyBytes`).
- `adapter.clone(settings)` is the copy each app works on: it inherits from the adapter and has its own `upgrades`, `handle` and `closing`.
- `HEAD`: after the `onSend` hooks the response is marked with `asHead()` and goes out without a body, with the headers and `Content-Length` of the `GET`.
- A stream body that ends up not being sent (an `onSend` hook replaced it, or the headers could not be written) is destroyed.
- `adapter.logger` takes any `AdapterLogger` (`debug`, `warn`, `error`); without one, errors go to the console.

## Replacing Bun's `websocket`

`upgrades.setBunWebSocket()` still accepts a single registration. To replace the handler, use `upgrades.replaceBunWebSocket(handler)`, which does not throw and can be called between `listen()`/`close()` cycles or with the server running (then the adapter calls `server.reload()`). `upgrades.clearBunWebSocket()` removes the handler starting with the next `listen()`; with the server running, Bun keeps the current handler (the adapter treats upgrades as accepted by it, without routing the request again). A `server.reload()` only applies to new connections: sockets already open keep the previous handler. If `reload()` fails, the error goes to the adapter logger and the previous handler stays active. The registration is per app. A `listen()` that received `params.websocket` ignores later replacements and logs an error. The ignored handler stays registered, so the next `listen()` with `params.websocket` throws the conflict error ("use only one"); call `upgrades.clearBunWebSocket()` before restarting the server.

## 🔗 Related Packages

- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - supplies the `create*Request` factories each adapter calls to build a typed `Request` from the runtime's native one
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - `AsterResponse` is what `onRequest` must return; adapters convert it to the runtime's native response and use it to build fallback/error responses
- Depended on by [asterflow](https://www.npmjs.com/package/asterflow) - the core framework picks a `driver` from `adapters`, sets its `onRequest`, and delegates `app.listen(...)` to `driver.listen(...)`

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
