# Getting started

AsterFlow is a TypeScript framework for HTTP APIs. The same routes run on Node and Bun, and the path parameters, the validated body, the middleware context and the plugin data are typed in the handler without code generation.

## Requirements

- Node 20 or later, or Bun 1.2 or later. The CLI needs Node 20.19, 22.12 or later.
- TypeScript 5.8 or later with `"strict": true`, if you use types.

## Create a project

The 3.0 beta is published with the `next` tag. Without it you get AsterFlow 2.x, which has a different API.

```bash
bunx @asterflow/cli@next init my-app
cd my-app
bun run dev
```

`npx @asterflow/cli@next init my-app` creates a Node project instead, which does not need Bun: start it with `npm run dev`. The CLI asks for the adapter and the plugins and writes a typed example route for each one; [its README](../packages/cli/README.md) lists every flag.

## Or install by hand

```bash
bun add asterflow@next @asterflow/router@next zod
```

A complete application:

```ts
// src/index.ts
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'
import { z } from 'zod'

const getUser = new Method({ path: '/users/:id.number' })
  .handler(({ url, response }) => response.success({ id: url.getParams().id }))

const createUser = new Method({ path: '/users' })
  .type(Method.POST)
  .schema(z.object({ name: z.string().min(1) }))
  .handler(({ schema, response }) => response.created({ name: schema.name }))

const app = new AsterFlow()
  .controller(getUser)
  .controller(createUser)

await app.listen({ port: 3000 })
```

Prefer TypeBox? Install `typebox`, add `import '@asterflow/router/typebox'` at the top of `src/index.ts` and write `.schema(Type.Object({ name: Type.String({ minLength: 1 }) }))`; see [Schemas](schemas.md#typebox).

`new AsterFlow()` uses the Node adapter, which also runs on Bun. `Method` without `.type()` answers `GET`.

Call it:

```ts
import './src/index'

const user = await fetch('http://localhost:3000/users/42')
console.assert(await user.text() === '{"id":42}')

const refused = await fetch('http://localhost:3000/users', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: '{"name":""}'
})
console.assert(refused.status === 422)
```

The refused request answers the [standard error body](errors.md), with the failed fields in `details.issues`. The handler did not run.

## Stop the server

```ts
import { AsterFlow } from 'asterflow'

const app = new AsterFlow()
await app.listen({ port: 3000 })
process.once('SIGTERM', () => void app.close())
```

`close()` stops accepting connections, waits for the requests in progress and runs the plugin `beforeClose` and `onClose` hooks. See [limits](limits.md#closing) for the waiting time.

## Next

- [Routing](routing.md), [schemas](schemas.md) and [middleware](middleware.md)
- [Plugins](plugins.md): the 15 official ones and how to write yours
- [Adapters](adapters.md): Node and Bun
- [Errors](errors.md), [security defaults](security.md) and [limits](limits.md)
- [Migrating from 2.x](migration/2.x-to-3.0.md)
