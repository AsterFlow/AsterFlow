<div align="center">

# AsterFlow

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=b4befe)

</div>

AsterFlow is a TypeScript framework for HTTP APIs. You write a route once and run it on Node, Bun, Express or Fastify. The path parameters, the validated body, what the middlewares resolved and what the plugins add are typed in the handler, without generated code.

> **3.0 is in beta.** Install it with the `next` tag. Without it npm gives you 2.x, whose API is different. Coming from 2.x? Read the [migration guide](docs/migration/2.x-to-3.0.md).

## Install

Create a project, choosing the adapter and the plugins:

```bash
bunx @asterflow/cli@next init my-app     # Node and npm: npx @asterflow/cli@next init my-app
```

Or add it to an existing one (Node 20 or later, or Bun):

```bash
bun add asterflow@next @asterflow/router@next zod
```

## Quick start

```ts
// src/index.ts
import { AsterFlow } from 'asterflow'
import { Method, Middleware } from '@asterflow/router'
import { z } from 'zod'

const requireKey = new Middleware({
  name: 'requireKey',
  onRun({ request, response, next }) {
    const key = request.getHeaders()['x-api-key']
    if (key !== 'demo') return response.unauthorized({ error: 'UNAUTHORIZED', code: 'INVALID_KEY', message: 'Invalid key' })
    return next({ owner: 'ada' })
  }
})

const readTask = new Method({ path: '/tasks/:id.number' })
  .handler(({ url, response }) => response.success({ id: url.getParams().id }))

const createTask = new Method({ path: '/tasks' })
  .type(Method.POST)
  .use(requireKey)
  .schema(z.object({ title: z.string().min(1), done: z.boolean().default(false) }))
  .handler(({ schema, owner, response }) => response.created({ ...schema, owner }))

const app = new AsterFlow()
  .controller(readTask)
  .controller(createTask)

await app.listen({ port: 3000 })
```

```bash
curl -X POST http://localhost:3000/tasks \
  -H 'X-Api-Key: demo' -H 'Content-Type: application/json' -d '{"title":"Write docs"}'
# 201 {"title":"Write docs","done":false,"owner":"ada"}
```

An invalid body answers 422 with the failed fields, and the handler does not run.

## What you get

- **One application, four servers.** Node (default), Bun, Express and Fastify, with the same routes, body parsing and errors. See [adapters](docs/adapters.md).
- **Schemas with zod 3, zod 4 or [kfg](https://www.npmjs.com/package/kfg).** Each one is optional. See [schemas](docs/schemas.md).
- **Predictable routing.** Typed parameters, groups, files as routes, and an error at startup for two routes that would match the same request. See [routing](docs/routing.md).
- **Safe defaults.** Bodies are limited, errors do not leak, guards are never skipped and a wrong configuration stops the startup. See [security](docs/security.md).
- **Plugins with hooks for the whole life of a request**, isolated per application. See [plugins](docs/plugins.md).

## Plugins

| Purpose | Packages |
| --- | --- |
| Routing and documentation | [`@asterflow/fs`](plugins/fs/README.md) (routes from files), [`@asterflow/openapi`](plugins/openapi/README.md) (OpenAPI 3.1) |
| Security | [`@asterflow/cors`](plugins/cors/README.md), [`@asterflow/helmet`](plugins/helmet/README.md), [`@asterflow/rate-limit`](plugins/rate-limit/README.md), [`@asterflow/csrf`](plugins/csrf/README.md) |
| Identity and state | [`@asterflow/jwt`](plugins/jwt/README.md), [`@asterflow/auth`](plugins/auth/README.md), [`@asterflow/cookie`](plugins/cookie/README.md), [`@asterflow/session`](plugins/session/README.md) |
| Data and real time | [`@asterflow/multipart`](plugins/multipart/README.md) (uploads), [`@asterflow/websocket`](plugins/websocket/README.md) |
| Delivery | [`@asterflow/static`](plugins/static/README.md), [`@asterflow/http-proxy`](plugins/http-proxy/README.md), [`@asterflow/compression`](plugins/compression/README.md) |

Add them to a project with `bunx @asterflow/cli@next add cors helmet`, or by hand with the `@next` tag.

## Documentation

| | |
| --- | --- |
| Start | [Getting started](docs/getting-started.md), [migrating from 2.x](docs/migration/2.x-to-3.0.md), [changelog](CHANGELOG.md) |
| Guides | [Routing](docs/routing.md), [schemas](docs/schemas.md), [middleware](docs/middleware.md), [plugins and hooks](docs/plugins.md), [adapters](docs/adapters.md) |
| Reference | [Errors](docs/errors.md), [security defaults](docs/security.md), [limits](docs/limits.md) |
| Project | [Versioning](VERSIONING.md), [release process](docs/releasing.md) |

## Packages

| Package | Description |
| --- | --- |
| [`asterflow`](core/README.md) | the application: routes, plugins and the life of a request |
| [`@asterflow/router`](packages/router/README.md) | `Method`, `Router`, `Middleware` and the validation of schemas |
| [`@asterflow/adapter`](packages/adapter/README.md) | connects the application to Node, Bun, Express and Fastify |
| [`@asterflow/request`](packages/request/README.md) | one typed request over the four runtimes |
| [`@asterflow/response`](packages/response/README.md) | response helpers, cookies, files and streams |
| [`@asterflow/plugin`](packages/plugin/README.md) | to write plugins |
| [`@asterflow/cli`](packages/cli/README.md) | `asterflow init`, `add`, `list` and `generate` |

The path parser is [`url-ast`](https://github.com/AsterFlow/url-ast) and the route tree is [`reminist`](https://github.com/AsterFlow/Reminist).

## Contributing

```bash
bun install
bun run test
bun run check:all     # everything CI checks
```

## License

[MIT](LICENSE)
