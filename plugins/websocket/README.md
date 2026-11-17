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
bun install @asterflow/websocket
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
- **Typed messages** - pass a zod or tsh `schema` and `message` receives the parsed value, typed. Invalid JSON or a schema failure closes with `1007` and the fixed reason `Invalid message` (or, with `invalidMessage: 'error'`, sends `{ error, message, issues? }` where `issues` is `{ path, message }[]`); the full schema error is only logged at debug level; a binary frame on a JSON route closes with `1003`.
- **Handshake security** - RFC 6455 validation (`400`/`426` with a JSON error body), an `Origin` allowlist against cross-site WebSocket hijacking (same-origin by default) and an `upgrade` hook for authentication (`false` answers `401` with `WWW-Authenticate: Bearer`, a thrown `WebSocketError` answers with its own status, an object becomes `conn.data`).
- **Limits** - `maxPayload` per plugin and per route (`1009`), backpressure policy (`drop` or close with `1008`) through `maxBufferedAmount`.
- **Rooms and broadcast** - `conn.join(room)`, `conn.publish(room, data, { exceptSelf })`, `app.websocket.broadcast()` and `app.websocket.room(room).send()`.
- **Heartbeat** - ping/pong with an unref'd interval on Node (dead peers are terminated after two missed pongs); `idleTimeout` + `sendPings` on Bun.
- **Graceful shutdown** - `app.close()` sends `1001 Server shutting down` to every client and terminates whoever does not finish the close handshake within `closeTimeout`.

## ❓ How to Use

Declare a WebSocket route with `.ws({...})`:

```ts
import { Method } from '@asterflow/router'
import { z } from 'zod'

export default new Method({ path: '/chat/:room' })
  .ws({
    schema: z.object({ text: z.string().max(500) }),
    upgrade: (request) => {
      const token = request.getHeaders()['authorization']
      return token ? { user: token.slice(7) } : false // false -> 401
    },
    open(conn) {
      conn.join(conn.params.room)          // params typed from the path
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

A route with only `.ws()` answers a plain HTTP `GET` with `426 Upgrade Required`. Add `.handler(...)` after `.ws()` to also serve HTTP on the same path.

Send from anywhere through the per-app hub:

```ts
app.websocket.broadcast({ type: 'deploy', version: '2.3.0' })
app.websocket.room('lobby').send('hello lobby')
console.log(app.websocket.size)
```

`conn.send()` returns `'sent' | 'queued' | 'dropped' | 'closed'` and never throws on a closed socket. `conn.close(code, reason)` only accepts valid application codes (`1000-1003`, `1007-1014`, `3000-4999`) and trims the reason to 123 bytes.

### Configuration

| Option | Default | Description |
| --- | --- | --- |
| `origins` | same-origin | `string[]` of exact origins or `(origin, request \| undefined) => boolean`; per route with `.ws({ origins })` |
| `allowMissingOrigin` | `true` | Accept clients without an `Origin` header (non-browser clients); checked before any policy |
| `trustProxy` | `false` | Use the first `X-Forwarded-Host` instead of `Host` for the same-origin check |
| `protocols` | none | Supported subprotocols in preference order |
| `maxPayload` | `1 MiB` | Maximum message size; routes may only lower it |
| `heartbeatInterval` | `30000` | Ping interval in ms on Node/Express/Fastify (`0` disables) |
| `idleTimeout` | `120` | Bun idle timeout in seconds |
| `maxQueuedMessages` | `1024` | Received messages waiting for the (serial) handler; above it the connection closes with `1008` |
| `maxBufferedAmount` | `1 MiB` | Outgoing buffer size that triggers the `backpressure` policy |
| `backpressure` | `'drop'` | `'drop'` the message or `'close'` the connection with `1008` |
| `closeTimeout` | `5000` | How long `app.close()` waits for the close handshake |
| `perMessageDeflate` | `false` | Enable `permessage-deflate` |
| `invalidMessage` | `'close'` | `'close'` with `1007` or send `{ error, message, issues? }` and keep the socket open |

### Notes

- On Bun the plugin registers the `Bun.serve` websocket handlers itself; do not also pass `websocket` to `app.listen()` (the core rejects the conflict). Each app registers its own handler (`upgrades.replaceBunWebSocket`) and `app.close()` removes it, unless another party replaced it in the meantime.
- An upgrade still waiting on the route `upgrade` hook when the app closes is rejected with `503 WS_SHUTTING_DOWN`.
- A handler that throws (or rejects) calls `error` and closes with `1011`; it never becomes an unhandled rejection.
- `conn.send()` returns `'queued'` when the outgoing buffer did not flush at once; the route `drain` handler fires when it empties (Bun natively; Node/Express/Fastify through the `ws` write callback).
- `open` and `message` run in order per connection: messages wait for an async `open` and for the previous message.
- Same-origin compares only the host of `Origin` with `Host` (the scheme is ignored). Behind a TLS-terminating proxy that rewrites `Host`, set `trustProxy: true` or list the public origins. A function policy only receives present origins: a missing `Origin` is decided by `allowMissingOrigin` first.
- Message queue: `open` and `message` run serially. Messages still queued are dropped when the connection closes or when `open` throws, so `message` never runs after `close`.
- Payload limits: on Node/Express/Fastify the route `maxPayload` is enforced by `ws` while the frame is received (one internal server per distinct limit). On Bun the native `maxPayloadLength` is the plugin-wide limit; a stricter route limit is checked after the frame arrives, so memory per frame is bounded by the plugin `maxPayload`.
- An upgrade to a path without a `.ws()` route is not taken by the plugin: on Node/Express/Fastify the core answers `426` and closes the socket, on Bun the request continues as normal HTTP (`404` for unknown paths).

## 🔗 Related Packages

- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()`
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.ws(...)` to `Method` via declaration merging
- [@asterflow/adapter](https://www.npmjs.com/package/@asterflow/adapter) - uses the adapter upgrade API (`onUpgrade`, `upgrades.replaceBunWebSocket` / `clearBunWebSocket`)
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - handshake errors use the standard `{ error, code, message }` body

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
