# Runtime

AsterFlow serves the application on the runtime the process runs on: `Bun.serve` under Bun, `node:http` under Node.js. There is nothing to install or configure, and routes, plugins, body limits and errors behave the same on both.

```ts
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'

const ping = new Method({ path: '/ping' }).handler(({ response }) => response.success({ ok: true }))

const app = new AsterFlow().controller(ping)

await app.listen({ port: 3000 })
console.assert((await fetch('http://localhost:3000/ping')).ok)
await app.close()
```

`app.listen()` takes the same options on both runtimes:

| Option | Meaning |
| --- | --- |
| `port` | TCP port; `0` picks a free one (default: `3000` on both runtimes) |
| `hostname` | Interface to bind, such as `'127.0.0.1'` (default: every interface) |

AsterFlow 3 has no Express or Fastify adapter. An application that used one can [move route by route](migration/2.x-to-3.0.md#the-express-and-fastify-adapters-were-removed).

## Which runtime is serving

`app.runtime` is `'bun'` or `'node'`. After `listen()`, `app.server` is the native server: a `Bun.Server` on Bun, an `http.Server` on Node.js. `app.is(runtime)` narrows `app.runtime` and `app.server`, so what only one of them has needs no cast:

```ts
import { AsterFlow, Runtime } from 'asterflow'
import type { AddressInfo } from 'node:net'

const app = new AsterFlow()
await app.listen({ port: 0 })
let port: number | undefined
if (app.is(Runtime.Bun)) port = app.server?.port
if (app.is(Runtime.Node)) port = (app.server?.address() as AddressInfo).port
console.assert(Number(port) > 0)
await app.close()
```

`app.server` and the Bun socket handlers use the types of `@types/bun`, which `@asterflow/core` installs for you.

Each application has its own server: two applications in one process do not affect each other. A second `listen()` without `close()` throws.

## WebSocket

`@asterflow/websocket` works on both runtimes. A plugin that handles upgrades by itself registers a handler with `app.adapter.onUpgrade()`; on Bun it also gives the socket handlers of `Bun.serve` to `app.adapter.upgrades.set()` before `listen()` (in `beforeInitialize`); calling it while the server runs throws. On Bun the upgrade handlers only run when `upgrades.set()` was called before `listen()`: without socket handlers Bun cannot upgrade, so an upgrade request is routed like any other. A handler that returns `true` must have upgraded the request: on Bun, `true` without a successful `server.upgrade()` answers the AsterFlow 500; on Node, `true` means the handler owns the socket and must answer or close it. See the [websocket README](../plugins/websocket/README.md).
