# Adapters

The adapter connects the application to a server. Routes and plugins do not change with it.

| Adapter | `listen` arguments | Needs |
| --- | --- | --- |
| `adapters.node` (default) | `{ port, host? }`, as `http.Server.listen` | |
| `adapters.bun` | `{ port, hostname? }`, as `Bun.serve` | Bun |

AsterFlow 3 has no Express or Fastify adapter. An application that used one can [move route by route](migration/2.x-to-3.0.md#the-express-and-fastify-adapters-were-removed).

## Node and Bun

```ts
import { AsterFlow } from 'asterflow'
import { adapters } from '@asterflow/adapter'
import { Method } from '@asterflow/router'

const ping = new Method({ path: '/ping' }).handler(({ response }) => response.success({ ok: true }))

// Use `adapters.bun` on Bun: the routes stay the same.
const app = new AsterFlow({ driver: adapters.node }).controller(ping)

await app.listen({ port: 3000 })
console.assert((await fetch('http://localhost:3000/ping')).ok)
await app.close()
```

## One driver per application

`new AsterFlow({ driver })` clones the adapter. Reach the running server with `app.driver.server`, never with `adapters.node`, and two applications in one process do not affect each other.

A second `listen()` without `close()` throws.
