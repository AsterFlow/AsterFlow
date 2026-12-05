# Schemas

`.schema()` validates the request body before the handler runs, and `.query()` and `.params()` validate the query string and the path parameters. They accept zod, TypeBox and any other [Standard Schema](https://standardschema.dev), and you can mix libraries in one application:

| Library | Versions | Import |
| --- | --- | --- |
| zod 3 | 3.25.67 or later | `import { z } from 'zod'` |
| zod 4 | 4.x, and `zod/v4` of zod 3.25 | `import { z } from 'zod'` |
| TypeBox | `typebox` 1.x (not `@sinclair/typebox`) | `import { Type } from 'typebox'`, plus `import '@asterflow/router/typebox'` once |
| valibot, arktype and the other Standard Schema libraries | any version with `~standard` | the library's own import |

The router depends on none of them: zod and typebox are optional peer dependencies, so install the one you use.

Anything else throws a `TypeError` when the route is declared, not on the first request. Async schemas (an async refinement or transform) throw when they validate.

## zod

```ts
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'
import { z } from 'zod'

const route = new Method({ path: '/users' })
  .type(Method.POST)
  .schema(z.object({ name: z.string().trim().min(1), role: z.enum(['user', 'admin']).default('user') }))
  .handler(({ schema, response }) => response.created(schema))

await new AsterFlow().controller(route).listen({ port: 3000 })

const post = (body: string) => fetch('http://localhost:3000/users', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body
})

// `schema` is the parsed value: trimmed, with defaults and without unknown keys.
const created = await post('{"name":" Ada ","other":1}')
console.assert(await created.text() === '{"name":"Ada","role":"user"}')

const refused = await post('{}')
const { code, details } = await refused.json() as { code: string, details: { issues: { path: string[] }[] } }
console.assert(refused.status === 422 && code === 'VALIDATION_FAILED' && details.issues[0]?.path[0] === 'name')
```

## TypeBox

TypeBox is not a Standard Schema, so its support is a separate entry point. Import `@asterflow/router/typebox` once, before the routes are declared (in the file that creates the application, for example). It registers the validator and adds TypeBox to the types: the handler gets `StaticDecode<T>`. Without it, a TypeBox schema is a type error and throws a `TypeError` when the route is declared.

```ts
import '@asterflow/router/typebox'
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'
import { Type } from 'typebox'

const route = new Method({
  path: '/users/:id',
  type: 'post',
  params: Type.Object({ id: Type.Integer({ minimum: 1 }) }),
  query: Type.Object({ notify: Type.Boolean({ default: false }) }),
  schema: Type.Object({ name: Type.String({ minLength: 1 }) }),
  handler: ({ params, query, schema, response }) => response.success({ id: params.id, notify: query.notify, name: schema.name })
})

await new AsterFlow().controller(route).listen({ port: 3001 })

const updated = await fetch('http://localhost:3001/users/7?notify=true', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: '{"name":"Ada","other":1}'
})
console.assert(await updated.text() === '{"id":7,"notify":true,"name":"Ada"}')
```

The value goes through the same steps as TypeBox's `Value.Parse`: defaults, conversion, then unknown keys are dropped (as zod does) before the check, and codecs are decoded. Each schema is compiled once, with `Compile` of `typebox/compile`.

Query and path values are strings. TypeBox converts them (`'7'` to `7`, `'true'` to `true`); zod needs `z.coerce.number()` for the same result.

`@asterflow/router/typebox` is an ES module, like `typebox`. From CommonJS, `require()` loads it on Node 20.19 or later.

AsterFlow 2.x accepted `@caeljs/tsh` (`t`). It is no longer supported; see the [migration guide](migration/2.x-to-3.0.md#schemas-caeljstsh-is-removed). kfg is not supported either: use TypeBox, which kfg is built on; see [From 3.0.0-beta.2](migration/2.x-to-3.0.md#from-300-beta2).

## What is validated

- Validation is synchronous. Do asynchronous checks (a database lookup) in a middleware or in the handler.
- It runs after the middlewares. A middleware receives the raw body as `schema: unknown`.
- The body is parsed by its `Content-Type`: JSON, `application/x-www-form-urlencoded` and text. A malformed body answers `400 INVALID_BODY` and the handler does not run.
- A refused body is never echoed in the response: an issue has `path`, `message` and `code`.
- Path and query parameters are typed by the [path template](routing.md#path-syntax), cookies by `.cookies()` of `@asterflow/cookie`, files by `.multipart()` and WebSocket messages by `.ws({ schema })`.

## Validating outside a route

Plugins use the same entry point as the core:

```ts
import { vendor, validate } from '@asterflow/router'
import { z } from 'zod'

const result = validate(z.object({ id: z.number() }), { id: 'x' })
console.assert(!result.success && result.issues[0]?.path[0] === 'id')
console.assert(vendor(z.string()) === 'zod')
```

`AnySchema` and `InferSchema<S>` are the matching types. `register(adapter)` teaches `vendor` and `validate` a library that is not a Standard Schema; `@asterflow/router/typebox` is built on it, and `Schemas` is the interface its types extend.

## OpenAPI

[`@asterflow/openapi`](../plugins/openapi/README.md) turns the schemas of the routes into an OpenAPI 3.1 document, with no annotation per route.
