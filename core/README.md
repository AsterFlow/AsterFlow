<div align="center">

# AsterFlow

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=core&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/asterflow?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> The core framework - ties together adapters, routing, plugins and responses into one typed `AsterFlow` app.

## 📦 Installation

```bash
bun add asterflow@next @asterflow/router@next zod
```

`@asterflow/router` has `Method`, `Router` and `Middleware`. Add `@asterflow/adapter@next` to pick another runtime and `@asterflow/response@next` to create responses outside a handler.

### ✨ Features

- **`new AsterFlow(options)`** - creates an app around a `driver` (an `@asterflow/adapter` instance, defaults to `adapters.node`)
- **`.controller(route)`** - registers a `Method`, or the routes of a `Router` (a group: `group.path('/sub').handler(...)`; one without routes throws)
- **`.group({ basePath, controllers })`** - registers a group of controllers under a shared path prefix
- **Route `use` middlewares** - run before the schema, and any of them can return (or throw) a response to stop the request. They receive the body, so it is read first (up to `maxBodyBytes`); to refuse a request before its body is read, use an `onRequest` hook
- **Schema validation** - with a [zod](https://zod.dev) schema (3.25+ or 4) or a [kfg](https://www.npmjs.com/package/kfg) `c` schema, the handler receives the parsed value as `schema`; an invalid body answers 422 `VALIDATION_FAILED` with the list of issues. Both libraries are optional peers: install the one you use
- **Plugin system** - `.use(plugin, config)` registers an `@asterflow/plugin` instance, applies its instance extensions, and wires up its `beforeInitialize`/`afterInitialize`/`onRequest`/`onResponse`/`onSend`/`onFinal`/`beforeClose`/`onClose` hooks
- **Graceful shutdown** - `app.close({ force? })` runs the plugins' `beforeClose`, stops the server (`driver.close()`) and runs `onClose`. Concurrent calls share one promise; once it settles, a new `close()` runs again, so listen → close → listen → close works and a failed close can be retried. A hook that throws does not stop the others: the server stops, `onClose` runs and `close()` then rejects with the error (an `AggregateError` for several). A `close()` issued while `listen()` is still starting waits for it and then stops that server. Calling `listen()` again while the app is listening throws
- **Streaming request bodies** - the core reads `request.getBody()` before middlewares and the handler, which buffers the body. Streaming consumers (proxies, uploads) either claim `request.getBodyStream()` in an `onRequest` hook, or mark the route with `RouteInspector.extend(route, { rawBody: true })` (from `@asterflow/router`): the core then skips the body read and the schema, and the handler reads the live stream
- **Merged plugin context** - every plugin's context is resolved once, when `.listen()` is called, and handed to every handler as `context.plugins` (not recomputed per request)
- **Trie-based route matching** - `app.routes` stores and matches the routes with `reminist`, keyed by HTTP method
- **Full type inference** - registering a route narrows the app's type so its path, params, schema and middleware context are known at every call site

## ❓ How to Use

Build routes with `Method`/`Router` and start the server with `.listen()`. This route runs an `auth` middleware, validates its body and receives both the validated body and the middleware context:

```ts
import { AsterFlow } from 'asterflow'
import { Method, Middleware } from '@asterflow/router'
import { z } from 'zod'

const auth = new Middleware({
  name: 'auth',
  onRun({ request, response, next }) {
    if (!request.getHeaders().authorization) {
      return response.unauthorized({
        error: 'UNAUTHORIZED',
        code: 'MISSING_TOKEN',
        message: 'Missing token'
      })
    }
    return next({ userId: 42 })
  }
})

const app = new AsterFlow() // defaults to the Node adapter

app.controller(
  new Method({ path: '/users' })
    .type(Method.POST)
    .use([auth])
    .schema(z.object({ name: z.string() }))
    .handler(({ schema, userId, response }) => {
      return response.created({
        message: 'User created',
        data: { id: userId, name: schema.name }
      })
    })
)

await app.listen({ port: 3000 })
```

```bash
curl -X POST localhost:3000/users -H 'authorization: token' -H 'content-type: application/json' -d '{"name":"Ada"}'
# 201 {"message":"User created","data":{"id":42,"name":"Ada"}}
```

`listen()` rejects when the port is in use, when a lifecycle hook fails, when a route has no handler or uses a plugin that is not registered (`.auth()` without `app.use(authPlugin)`), and never leaves the server up after that. A route added after `listen()` gets the same check and throws.

Plugins register onto the same instance with `.use()` and can add their own instance methods:

```ts
import { AsterFlow } from 'asterflow'
import { fsRoutingPlugin } from '@asterflow/fs'
import './routes.gen'

const app = new AsterFlow()
  .use(fsRoutingPlugin)

await app.listen({ port: 3000 })
```

Stop the server with `app.close()`; `app.driver.server` exposes the native server while it runs:

```ts
await app.listen({ port: 3000 })
process.on('SIGTERM', () => app.close())
```

## What the response is

- The injected `response`, with what the handler set on it. A handler that sets no body answers an empty one; the validated request body is never sent back.
- An `AsterResponse` returned **or thrown** by a handler or a middleware replaces it, `new AsterResponse()` included. Headers set on the injected one do not carry over.
- A `BodyReadError` thrown while the handler reads `request.getBodyStream()` answers as in the table below.
- Anything else thrown is logged and answers 500 `INTERNAL_ERROR`. The message of the error goes in `details.reason` only when `NODE_ENV` is `development` or `test`, read at run time; without `NODE_ENV` the client does not see it.

```ts
import { AsterResponse } from '@asterflow/response'

function assertOwner(owner: string, user: string) {
  if (owner !== user) throw new AsterResponse().forbidden({ message: 'Not yours' })
}
```

## Request bodies

Every adapter parses the body by its `Content-Type`, with the same result: JSON (`application/json`, `+json`), urlencoded forms, or text.

| Body | Answer |
| --- | --- |
| Larger than `maxBodyBytes` (default 1 MiB, chunked included) | 413 `PAYLOAD_TOO_LARGE` |
| Malformed (invalid JSON...) | 400 `INVALID_BODY` |
| Too slow (`body.timeoutMs`, default 30 s) | 408 `BODY_TIMEOUT` |
| Does not match the schema | 422 `VALIDATION_FAILED` |

The handler does not run in any of these cases, except on a `rawBody` route: there it is the handler that reads, and the same answer is sent when the read fails.

- **`maxBodyBytes`** - `new AsterFlow({ maxBodyBytes: 10 * 1024 * 1024 })` raises it and `Infinity` turns it off. Anything that is not a number from 0 (`NaN` from a missing variable, `'1mb'`) throws in the constructor, like the values of `body`. It applies to `getBody()` and `getBodyStream()`. On Bun, a single request or stream that raises the limit above 128 MiB also needs `maxRequestBodySize` in `listen()`; the app option does not.
- **`body`** (`{ drainCap?, drainTimeoutMs?, timeoutMs? }`) - how much of a refused upload is read and discarded before the connection closes, and how long a body may take to arrive.
- **`trustProxy`** - default of `request.getOrigin()` for trusting `Forwarded` (RFC 7239) and `X-Forwarded-Proto`/`X-Forwarded-Host`. Only enable it behind a proxy that rewrites those headers; `getOrigin({ trustProxy })` on the call wins.

## Routing rules

- **HEAD** - without its own `head` route, `HEAD` uses the `GET` route and is sent without a body (the GET's headers and `Content-Length`; RFC 9110 §9.3.2).
- **`'all'`** - `new Method({ path: '/x', methods: ['all'] })` matches any verb; a specific verb on the same path wins.
- **Conflicts are errors** - registering the same method and path twice throws, and so does a dynamic route next to a route that accepts anything (`/files/:name` and `/files/*`). The message names the routes.
- **Invalid paths are errors** - a mistake in the path grammar (an unknown type such as `:id.nubmer`) throws at registration.
- **Query in the path** - `/search?page.number=1&~q` declares the query: `url.getSearchParams()` applies defaults and types. A value is required unless it has `~` or a default, and a missing or invalid one answers 400 `AST_ERROR`, with its name in `details.param`.
- **`app.plugin(plugin | name)`** - a plugin's context without key collisions (the handlers' `plugins` is flattened). With the `Plugin` object the return is typed. In handlers use `instance.plugin(jwtPlugin)`; the `plugins` argument can be typed through augmentation: `declare module '@asterflow/router' { interface PluginContexts { secret: string } }`.
- **Hook order** - `plugin.on(event, fn, { order: 'first' | 'last', priority })`; without options the registration order applies.

## Route table (`app.routes`)

`app.routes` is the `Routes` of `@asterflow/router`. It works before `listen()`.

| Method | Use |
| --- | --- |
| `match(method, path)` | `Match` of a request, or `undefined`: `entry` (the route), `params`, `url`, `pathname` and `target`. It picks the route as a request does (exact method, `HEAD` falls back to `GET`, then `'all'`), and a query string in `path` is accepted. |
| `find(method, path)` | Only the route: `match()?.entry`. |
| `list()` | Every registered route, with its final path, in registration order. |
| `add(route, base?)` | What `app.controller()` and `app.group()` call. Prefer those two: they also type the app. |

```ts
const match = app.routes.match('GET', '/users/42?x=1')
match?.params // { id: 42 }
```

`params` is lazy: an invalid value (`abc` in `:id.number`) only throws, as an `ErrorLog` (re-exported by `asterflow`), when it is read. `match.parse()` validates the path and the declared query at once, as the core does before the handler.

## Plugin collisions

`listen()` warns when two plugins collide on a key of the flattened `plugins` object with different values. To avoid it, create one of them with `flatten: false` and read it with `app.plugin(plugin)`.

## Long plugin and controller chains (TS2589)

A single chain `new AsterFlow().use(p1).use(p2)...controller(r1)...` keeps the inferred types
(plugin extensions and route context) for any reasonable number of links.

Measured with TS 5.8.3 (isolated fixture; baseline ~210k instantiations):

| Chain | N=50 | N=100 | N=200 |
| --- | --- | --- | --- |
| only `.use()` | 0.25M | 0.35M | 0.71M |
| only `.controller()` | 0.63M | 1.83M | 6.56M |
| `.controller(router)`, 4 routes each | 3.3M | 12.3M | - |
| one `.group()` with N routers, 4 routes each | 0.39M | 0.70M | - |
| `.use()`+`.controller()` (N pairs) | 1.18M | 4.01M | 15.3M (5.9s) |

Extensions grow linearly. The route context is a union that grows with the chain,
so controllers cost ~O(n²): 200 controllers still compile, but the check time goes up.
Practical ceiling: ~100 `.use()`+`.controller()` pairs **in a single statement** (TypeScript allows 5M
instantiations per statement). Splitting the chain into statements (`const a = app.use(...)...; const b = a.controller(...)`)
resets that budget. For hundreds of routes, register them in one `.group({ basePath: '/', controllers: [...] })`, which takes routes and routers and grows linearly.

## Coming from 2.x

`app.method()` and `app.router()` are gone: they throw an error that shows the replacement. The [migration guide](https://github.com/AsterFlow/AsterFlow/blob/main/docs/migration/2.x-to-3.0.md) lists every change with code before and after.

```ts
// 2.x
app.method('post', { path: '/users', schema, handler })

// 3.0
app.controller(new Method({ path: '/users' }).type('post').schema(schema).handler(handler))
```

## 🔗 Related Packages

- [@asterflow/adapter](https://www.npmjs.com/package/@asterflow/adapter) - supplies the `driver` (Bun, Node) that `.listen()` delegates to
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - `Method`/`Router`/`Middleware` classes registered by `.controller()` and `.group()`
- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - plugin instances and types consumed by `.use()`
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - `AsterResponse` is what every request handler works with and returns
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - supplies the `Request` type passed into every route and middleware handler

## 📄 License

This project is licensed under the [MIT License](../LICENSE).
