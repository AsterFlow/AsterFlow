# Adapters

The adapter connects the application to a server. Routes and plugins do not change with it.

| Adapter | `listen` arguments | Needs |
| --- | --- | --- |
| `adapters.node` (default) | `{ port, host? }`, as `http.Server.listen` | |
| `adapters.bun` | `{ port, hostname? }`, as `Bun.serve` | Bun |
| `adapters.express` | `(express(), port)` | `express` 5 |
| `adapters.fastify` | `(fastify(), { port }, callback)` | `fastify` 5 |

`express` and `fastify` are optional peer dependencies: install only the one you use.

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

## Express

```ts
import { AsterFlow } from 'asterflow'
import { adapters } from '@asterflow/adapter'
import { Method } from '@asterflow/router'
import express from 'express'

const echo = new Method({ path: '/echo' })
  .type(Method.POST)
  .handler(({ schema, response }) => response.success(schema as Record<string, unknown>))

await new AsterFlow({ driver: adapters.express }).controller(echo).listen(express(), 3000)

const answer = await fetch('http://localhost:3000/echo', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: '{"a":1}'
})
console.assert(await answer.text() === '{"a":1}')
```

`express.json()` is not needed: AsterFlow parses the body by its `Content-Type`, with its own limit. If you mount a parser anyway, set its `limit` too, because an already parsed body can no longer be measured.

## Fastify

```ts
import { AsterFlow } from 'asterflow'
import { adapters } from '@asterflow/adapter'
import { Method } from '@asterflow/router'
import { fastify } from 'fastify'

const ping = new Method({ path: '/ping' }).handler(({ response }) => response.success({ ok: true }))

await new AsterFlow({ driver: adapters.fastify }).controller(ping).listen(fastify(), { port: 3000 }, (error) => {
  if (error) throw error
})
console.assert((await fetch('http://localhost:3000/ping')).ok)
```

AsterFlow is mounted in its own scope: the parsers and the error handler of your instance keep working for your Fastify routes and do not run for the AsterFlow ones. Your hooks do run. The [adapter README](../packages/adapter/README.md#on-express-and-fastify) has the details.

## One driver per application

`new AsterFlow({ driver })` clones the adapter. Reach the running server with `app.driver.server`, never with `adapters.node`, and two applications in one process do not affect each other.

A second `listen()` without `close()` throws.
