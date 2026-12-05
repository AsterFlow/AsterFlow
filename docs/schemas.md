# Schemas

`.schema()` validates the request body before the handler runs. It accepts any [Standard Schema](https://standardschema.dev), and you can mix libraries in one application:

| Library | Versions | Import |
| --- | --- | --- |
| zod 3 | 3.25.67 or later | `import { z } from 'zod'` |
| zod 4 | 4.x, and `zod/v4` of zod 3.25 | `import { z } from 'zod'` |
| valibot, arktype and the other Standard Schema libraries | any version with `~standard` | the library's own import |
| [kfg](https://www.npmjs.com/package/kfg) `c` | 1.8 or later, through `@asterflow/kfg` | `import { kfg } from '@asterflow/kfg'` |

The router depends on none of them: install the one you use.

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

## kfg

`c` schemas are TypeBox schemas, not Standard Schemas. Wrap them with `kfg()` of `@asterflow/kfg` (`npm install @asterflow/kfg kfg`); the types, the parsed value and the errors then work the same way:

```ts
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'
import { kfg } from '@asterflow/kfg'
import { c } from 'kfg'

const route = new Method({ path: '/servers' })
  .type(Method.POST)
  .schema(kfg(c.object({ host: c.string(), port: c.number({ default: 8080 }) })))
  .handler(({ schema, response }) => response.created({ host: schema.host, port: schema.port }))

await new AsterFlow().controller(route).listen({ port: 3000 })

const response = await fetch('http://localhost:3000/servers', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: '{"host":"db"}'
})
console.assert(await response.text() === '{"host":"db","port":8080}')
```

Two differences from zod: `c` converts strings to the declared number or boolean (`"8080"` becomes `8080`), as it does for environment variables, and keys that are not in the schema are kept unless it has `{ additionalProperties: false }`.

AsterFlow 2.x accepted `@caeljs/tsh` (`t`). It was replaced by `c`; see the [migration guide](migration/2.x-to-3.0.md#schemas-caeljstsh-is-replaced-by-kfg).

## What is validated

- Validation is synchronous. Do asynchronous checks (a database lookup) in a middleware or in the handler.
- It runs after the middlewares. A middleware receives the raw body as `schema: unknown`.
- The body is parsed by its `Content-Type`: JSON, `application/x-www-form-urlencoded` and text. A malformed body answers `400 INVALID_BODY` and the handler does not run.
- A refused body is never echoed in the response: an issue has `path`, `message` and `code`.
- Path and query parameters are typed by the [path template](routing.md#path-syntax), cookies by `.cookies()` of `@asterflow/cookie`, files by `.multipart()` and WebSocket messages by `.ws({ schema })`.

## Validating outside a route

Plugins use the same entry point as the core:

```ts
import { SchemaValidator } from '@asterflow/router'
import { z } from 'zod'

const result = SchemaValidator.validate(z.object({ id: z.number() }), { id: 'x' })
console.assert(!result.success && result.issues[0]?.path[0] === 'id')
console.assert(SchemaValidator.kind(z.string()) === 'zod')
```

`AnySchema` and `InferSchema<S>` are the matching types.

## OpenAPI

[`@asterflow/openapi`](../plugins/openapi/README.md) turns the schemas of the routes into an OpenAPI 3.1 document, with no annotation per route.
