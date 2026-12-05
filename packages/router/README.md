<div align="center">

# @asterflow/router

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=packages%2Frouter&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/router?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Typed route and middleware definitions (`Method`, `Router`, `Middleware`) for AsterFlow applications.

## 📦 Installation

Install it next to `asterflow`, with the schema library you use:

```bash
bun add asterflow@next @asterflow/router@next zod   # or any Standard Schema library
```

The router depends on no schema library: it validates through [Standard Schema](https://standardschema.dev).

### ✨ Features

- **`Method`** - `new Method({ path: '/users' }).type('post').use(...).schema(...).handler(...)`. Without `.type()` the verb is `GET`; `.type()` takes one verb or an array. The same in one object: `new Method({ path: '/users', type: 'post', use: auth, schema, handler })`.
- **`Router`** - a group: `new Router({ path: '/users', use: [...] })`. `group.path('/me')` and `group.type('get')` start a route that already has the prefix and the middlewares of the group.
- **`Middleware`** - `onRun` calls `next(params)` to continue (the parameters join the handler arguments) or returns an `AsterResponse` to stop. It also receives the `context` left by the previous middlewares.
- **Schema validation** - any Standard Schema: zod 3.24+, zod 4 (`zod`, `zod/v4`, `zod/v4-mini`), valibot, arktype, or the `c` builder of [kfg](https://www.npmjs.com/package/kfg) through `@asterflow/kfg`. The inferred type is the handler's `schema`.
- **Route groups in paths** - a segment in parentheses (`(protected)`) is organizational only and never reaches the URL.

## ❓ How to Use

```ts
import { Method } from '@asterflow/router'
import { z } from 'zod'

export default new Method({ path: '/users' })
  .type('post')
  .schema(z.object({ name: z.string(), email: z.string().email() }))
  .handler(({ schema, response }) => {
    return response.created({ message: 'User created', data: { user: schema } })
  })
```

With middlewares and a group:

```ts
import { Middleware, Router } from '@asterflow/router'

const requireAuth = new Middleware({
  name: 'auth',
  onRun({ request, response, next }) {
    const token = request.getHeader('authorization')
    if (!token) return response.unauthorized({ message: 'Missing token' })
    return next({ user: { id: token } })
  }
})

export const users = new Router({ path: '/users', use: [requireAuth] })

export default users.path('/me').handler(({ user, response }) => response.success({ id: user.id }))
```

`users.type('get')` leaves the route without a path of its own: `@asterflow/fs` fills it from the file name. `.type()`, `.use()`, `.schema()` and the plugin methods only exist before `.handler()`.

A middleware must return what `next(...)` returned, or a response of `response.*`. Anything else is a `TypeError` that names the middleware, and the request is refused with a 500: a forgotten `return`, a plain object such as `{ status: 401 }`, a web `Response`, an `Error`. The TypeScript types refuse them too. The result of `next()` is opaque: return it without reading or copying it.

A value that is not a middleware (a plain function, `undefined` from a circular import) is refused by `.use()` and by the `use` options, with its position. `use: undefined` is refused too: leave the key out when there is no middleware.

A `Router` is only a group: `app.controller(users)` registers the routes started with `users.path()` and `users.type()`, and the ones given to `users.controller()`.

### One file per route

`controller()` adds finished routes to a group, so each route can have its own file:

```ts
import { Method, Router } from '@asterflow/router'

// list.ts, create.ts and remove.ts
const listUsers = new Method().handler(({ response }) => response.success([]))
const createUser = new Method().type('post').handler(({ response }) => response.created({}))
const removeUser = new Method({ path: '/:id' }).type('delete').handler(({ response }) => response.noContent())

// index.ts: GET /users, POST /users and DELETE /users/:id
export default new Router({ path: '/users' }).controller(listUsers, createUser, removeUser)
```

`new Router({ path: '/users', controllers: [listUsers, createUser] })` is the same.

- The group prefix goes before the path of the route. A route without a path answers at the prefix. Without a prefix, `@asterflow/fs` takes it from the file.
- The group middlewares run before the ones of the route. The handler type only knows the middlewares of its own chain, so a route that reads their values should start with `group.path()`.
- The route is copied: the original does not change and can be added to other groups.
- A `Router` can be added too, with its own prefix and middlewares: `/b` of a group `/in` added to `/api` is `/api/in/b`. Add its routes first: a group without routes is refused, and a group that was already added to another one throws when it gets a new route.

### Builders are immutable

Every step returns a new route, so a partly built route can be shared:

```ts
import { Method } from '@asterflow/router'

const base = new Method({ path: '/reports' })
export const list = base.handler(({ response }) => response.success([]))
export const create = base.type('post').handler(({ response }) => response.created({}))
// `base` is still a GET route without a handler.
```

Calling a step and ignoring its result does nothing. A `Router` is the exception: `path()`, `type()` and `controller()` add routes to that group.

### Schemas with kfg

`c` schemas are not Standard Schemas: wrap them with `kfg()` of [`@asterflow/kfg`](../../plugins/kfg/README.md).

```ts
import { Method } from '@asterflow/router'
import { kfg } from '@asterflow/kfg'
import { c } from 'kfg'

// The literals of an enum are only inferred when it is declared on its own, with `as const`.
const role = c.enum(['user', 'admin'] as const)

export default new Method({ path: '/accounts' })
  .type('post')
  .schema(kfg(c.object({ email: c.email(), age: c.optional(c.number()), role })))
  .handler(({ schema, response }) => response.created({ email: schema.email, role: schema.role }))
```

Differences between the libraries: kfg converts compatible values (`"5"` becomes `5` for `c.number()`) and keeps unknown keys unless the object has `additionalProperties: false`. zod removes unknown keys and converts only with `z.coerce`. Validation is synchronous for all of them: an async refinement or transform throws.

A value that is not a Standard Schema is refused by `.schema()` with a `TypeError`. Schemas of `@caeljs/tsh`, accepted in 2.x, are not supported.

### Code written for 2.x

`new Method('post', { ... })`, `new Router({ methods })`, `Method.create()`, `Router.create()` and `Router.builder()` were removed. See the [migration guide](../../docs/migration/2.x-to-3.0.md).

## 🔌 For plugin authors

| Export | Use |
| --- | --- |
| `RouteInspector.inspect(route)` | Reads the state of a route or group: `path`, `methods`, `middlewares`, `schema`, `extensions`, `handler`. |
| `RouteInspector.extend(route, data)` | Returns a new route with `data` in its `extensions`. The route passed in does not change. With `requiredPlugins: ['<name>']`, `listen()` refuses the route when that plugin is not registered. |
| `RouteInspector.addMethod(name, fn)` | Adds a chain method (`.cache()`, `.ws()`) to every route. It refuses the name of an existing method. |
| `RouteInspector.mount(route, path)` | Gives a path to a route without one (used by `@asterflow/fs`). |
| `app.routes` (`Routes`) | Route table of an app: `match(method, path)` returns a `Match` with the route and its params, `find(method, path)` returns its `RouteEntry` without the params (the route is `.route`), and `list()` returns every entry. |
| `SchemaValidator.kind(schema)` / `.validate(schema, value)` | Returns the vendor of a Standard Schema / runs it, with the issues in one shape. |
| `Method.run(definition, { instance, request, response, plugins })` | Runs a matched route: body, middlewares, schemas and handler. `definition` comes from `RouteInspector.inspect(route)`. It rejects with a `BodyReadError` when the body cannot be read. The app calls it for every matched request; a mixin wraps the `run` method of the app. |
| `Middleware.run(route, args)` | Runs the middlewares of a route outside the HTTP flow, such as a WebSocket upgrade. |

The `@asterflow/plugin` README has a [complete chain method](../plugin/README.md#add-a-method-to-the-route-chain). Exports tagged `@internal` are for the official packages and may change in any release.

## 🔗 Related Packages

- [asterflow](https://www.npmjs.com/package/asterflow) - core framework, depends on this package to register and run routes
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - request abstraction; this package imports its `Request`/`AsterRequest` types for route and middleware handlers
- [@asterflow/fs](https://www.npmjs.com/package/@asterflow/fs) - filesystem-based routing plugin, builds routes with `Method`/`Router`
- [@asterflow/multipart](https://www.npmjs.com/package/@asterflow/multipart) - multipart upload plugin, extends `Method` routes

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
