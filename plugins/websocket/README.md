<div align="center">

# @asterflow/websocket

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fwebsocket&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/websocket?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> WebSocket routes for AsterFlow on Node, Bun, Express and Fastify, with typed and validated messages, rooms, broadcast, heartbeat and graceful shutdown.

## 📦 Installation

```bash
bun add asterflow@next @asterflow/websocket@next
```

Register the plugin on an AsterFlow app:

```ts
import { AsterFlow } from 'asterflow'
import { websocketPlugin } from '@asterflow/websocket'

const app = new AsterFlow()
  .use(websocketPlugin, { origins: ['https://app.example.com'] })
```

### ✨ Features

- **One API, four runtimes** - Node, Express and Fastify accept through the `ws` package (`noServer` + `handleUpgrade`); Bun uses its native `Bun.serve` websocket handlers. Your handlers see the same `WebSocketConnection` everywhere.
- **Route extension** - `.ws({ open, message, close, error, drain })` on `Method`; the path params (`/chat/:room`) and the request headers are available on `open`.
- **Typed messages** - pass a [kfg](https://www.npmjs.com/package/kfg) (`c`) or zod 3/4 `schema` and `message` receives the parsed value, typed. Text that is not JSON closes with `1007` and the reason `Invalid JSON`, and a schema failure with `1007` and `Invalid message` (or, with `invalidMessage: 'error'`, sends `{ error, message, issues? }` where `issues` is `{ path, message, code }[]`, without the received value); the issues are also logged at debug level; a binary frame on a JSON route closes with `1003`.
- **Handshake security** - RFC 6455 validation (`400`/`426` with a JSON error body), an `Origin` allowlist against cross-site WebSocket hijacking (same-origin by default) and an `upgrade` hook for authentication (only `true` or an object accepts; anything else answers `401` with `WWW-Authenticate: Bearer`, a thrown `WebSocketError` answers with its own status, an object becomes `conn.data`).
- **Guards** - the `onRequest` hooks of every plugin (`auth`, `jwt`, `rate-limit`, `session`...) and the middlewares of the route run before a handshake is accepted.
- **Limits** - `maxPayload` per plugin and per route (`1009`), backpressure policy (`drop` or close with `1008`) through `maxBufferedAmount`, bounded queue of received messages (`maxQueuedMessages`, `maxQueuedBytes`).
- **Rooms and broadcast** - `conn.join(room)`, `conn.publish(room, data, { exceptSelf })`, `app.websocket.broadcast()` and `app.websocket.room(room).send()`.
- **Heartbeat** - ping/pong with an unref'd interval on Node (dead peers are terminated after two missed pongs); `idleTimeout` + `sendPings` on Bun.
- **Graceful shutdown** - `app.close()` sends `1001 Server shutting down` to every client and terminates whoever does not finish the close handshake within `closeTimeout`. Handshakes that arrive meanwhile, or are still running their hooks, get `503 WS_SHUTTING_DOWN`.

## ❓ How to Use

Declare a WebSocket route with `.ws({...})`:

```ts
import { Method } from '@asterflow/router'
import { z } from 'zod'

export const chat = new Method({ path: '/chat/:room' })
  .ws({
    schema: z.object({ text: z.string().max(500) }),
    upgrade: (request) => {
      const token = request.getHeaders()['authorization']
      return token ? { user: token.slice(7) } : false // false -> 401
    },
    open(conn) {
      conn.join(conn.params.room)            // params typed from the path: { room: string }
      conn.json({ welcome: conn.data.user }) // data typed from `upgrade`
    },
    message(conn, data) {                  // data: { text: string }
      conn.publish(conn.params.room, { from: conn.data.user, text: data.text }, { exceptSelf: true })
    },
    close(conn, code, reason) {
      console.log(conn.id, 'left', code, reason)
    }
  })
```

A route with only `.ws()` answers a plain HTTP `GET` with `426 Upgrade Required`. Add `.handler(...)` after `.ws()` to also serve HTTP on the same path. With `@asterflow/fs` the path comes from the file (`src/routes/chat/[room].ts` -> `/chat/:room`): use `new Method().type(Method.GET).ws(...)`, where `conn.params` is a `Record<string, string>`.

With `@asterflow/openapi` installed, every route is documented automatically; `.openapi({...})` is optional and only enriches it. A ws-only route (no `.handler()`) is documented as a plain `GET` with the default `200` response, which does not describe the handshake. Hide it with `.openapi({ hide: true })` or describe it with `.openapi({ summary: 'WebSocket', responses: { 101: { description: 'Switching Protocols' }, 426: { description: 'Upgrade Required' } } })`.

### Guards and the handshake

Before accepting, the plugin checks in this order: path params (`400`), the RFC 6455 handshake (`400`/`426`), the `Origin` (`403`), the `onRequest` hooks of the other plugins, the middlewares of the route and the `upgrade` hook. Whatever a guard answers is sent to the client as a normal HTTP response, which also goes through `onSend`.

The second argument of `upgrade` is what the middlewares passed to `next()`, with its type:

```ts
import { Method, Middleware } from '@asterflow/router'
import '@asterflow/websocket'

const account = new Middleware({
  name: 'account',
  onRun: ({ request, response, next }) => {
    const user = request.getHeaders()['x-user']
    return user ? next({ user }) : response.unauthorized({ code: 'NO_USER' })
  }
})

export const chat = new Method({ path: '/chat/:room' })
  .use([account])
  .ws({
    upgrade: (_request, context) => ({ user: context.user }),
    message(conn, data) { conn.send(`${conn.data.user}: ${String(data)}`) }
  })
```

With `@asterflow/auth` registered, `.auth().ws({...})` is enough: the handshake of an anonymous client is refused.

An accepted connection has no HTTP response, so `onSend`, `onResponse` and `onFinal` do not run for it, and headers or cookies set by a guard are not sent. In particular, a change made to the session during the handshake is not saved.

### Sending

Send from anywhere through the per-app hub:

```ts
app.websocket.broadcast({ type: 'deploy', version: '2.3.0' })
app.websocket.room('lobby').send('hello lobby')
console.log(app.websocket.size)
```

`conn.send()` returns `'sent' | 'queued' | 'dropped' | 'closed'` and never throws on a closed socket. `conn.close(code, reason)` only accepts valid application codes (`1000-1003`, `1007-1014`, `3000-4999`) and trims the reason to 123 bytes.

### Configuration

The defaults are exported as `DEFAULT_CONFIG` (frozen, `Readonly<WebSocketConfig>`); pass overrides to `app.use(websocketPlugin, {...})` instead of mutating it. An option left `undefined` keeps its default. `listen()` rejects an unknown option or an invalid value, and `.ws()` does the same for the route options.

| Option | Default | Description |
| --- | --- | --- |
| `origins` | same-origin | `string[]` of exact origins (`https://app.example.com`) or `(origin, request \| undefined) => boolean`; `() => true` accepts every origin, `'*'` is refused; per route with `.ws({ origins })` |
| `allowMissingOrigin` | `true` | Accept clients without an `Origin` header (non-browser clients); checked before any policy |
| `trustProxy` | `false` | Use the first `X-Forwarded-Host` instead of `Host` for the same-origin check |
| `protocols` | none | Supported subprotocols in preference order |
| `maxPayload` | `1 MiB` | Maximum message size; routes may only lower it |
| `heartbeatInterval` | `30000` | Ping interval in ms on Node/Express/Fastify (`0` disables) |
| `idleTimeout` | `120` | Bun idle timeout in seconds, up to `960` |
| `maxQueuedMessages` | `1024` | Received messages waiting for the (serial) handler; above it the connection closes with `1008` |
| `maxQueuedBytes` | `4 MiB` | Bytes of the received messages waiting for the handler, the running one included; a message that would go over it closes the connection with `1008`. A message that finds nothing waiting always passes |
| `maxBufferedAmount` | `1 MiB` | Outgoing buffer size that triggers the `backpressure` policy |
| `backpressure` | `'drop'` | `'drop'` the message or `'close'` the connection with `1008` |
| `closeTimeout` | `5000` | How long `app.close()` waits for the close handshake |
| `perMessageDeflate` | `false` | Enable `permessage-deflate` |
| `invalidMessage` | `'close'` | `'close'` with `1007` or send `{ error, message, issues? }` and keep the socket open |

### Notes

- On Bun the plugin registers the `Bun.serve` websocket handlers itself; do not also pass `websocket` to `app.listen()` (the core rejects the conflict). Each app registers its own handler (`upgrades.replaceBunWebSocket`) and `app.close()` removes it, unless another party replaced it in the meantime.
- A handler that throws (or rejects) calls `error` and closes with `1011`; it never becomes an unhandled rejection. `close`, `error` and `drain` may be async too; a failure there is only logged.
- `conn.send()` returns `'queued'` when the outgoing buffer did not flush at once; the route `drain` handler fires when it empties (Bun natively; Node/Express/Fastify through the `ws` write callback).
- `open` and `message` run in order per connection: messages wait for an async `open` and for the previous message.
- Same-origin compares only the host of `Origin` with `Host` (the scheme is ignored). Behind a TLS-terminating proxy that rewrites `Host`, set `trustProxy: true` or list the public origins. A function policy only receives present origins: a missing `Origin` is decided by `allowMissingOrigin` first.
- Message queue: `open` and `message` run serially. Messages still queued are dropped when the connection closes or when `open` throws, so `message` never runs after `close`.
- Payload limits: on Node/Express/Fastify the route `maxPayload` is enforced by `ws` while the frame is received (one internal server per distinct limit). On Bun the native `maxPayloadLength` is the plugin-wide limit; a stricter route limit is checked after the frame arrives, so memory per frame is bounded by the plugin `maxPayload`.
- A client that breaks the protocol (a frame over `maxPayload`, invalid UTF-8) is logged at debug level. On Node the route `error` hook receives it, the client sees the proper code (`1009`, `1007`...) and the `close` hook reports `1006`, because the client never answered the close. Bun drops the socket over its native limit without calling `error`, and the client may see `1006`.
- An upgrade to a path without a `.ws()` route is not taken by the plugin: on Node/Express/Fastify the core answers `426` and closes the socket, on Bun the request continues as normal HTTP (`404` for unknown paths).

## 🔗 Related Packages

- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()`
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.ws(...)` to `Method` via declaration merging
- [@asterflow/adapter](https://www.npmjs.com/package/@asterflow/adapter) - uses the adapter upgrade API (`onUpgrade`, `upgrades.replaceBunWebSocket` / `clearBunWebSocket`)
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - handshake errors use the standard `{ error, code, message }` body

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
