<div align="center">

# @asterflow/router

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=packages%2Frouter&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/router?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Typed route and middleware definitions (`Method`, `Router`, `Middleware`) for AsterFlow applications.

## 📦 Installation

```bash
bun install @asterflow/router
```

### ✨ Features

- **`Method`** - `Method.type(Method.POST).use(...).schema(...).handler(...)`. Without `.type()` the verb defaults to `GET`; with `.type()` the argument is required (a single verb or an array).
- **`Router`** - a group: `new Router({ path: '/users', use: [...] })`. `group.type(Method.GET)` returns a route builder with the group's middlewares already applied - the same chain a `Method` has (`.type()`, `.use()`, `.schema()`, `.handler()`) plus any plugin method. `group.path('update')` builds a route at an explicit sub-path.
- **`Middleware`** - `new Middleware({ name, onRun })`. `onRun` calls `next(params)` to continue (merging into the handler args) or returns an `AsterResponse` to short-circuit. Middlewares also receive the accumulated `context`, so one can reuse what a previous middleware resolved.
- **Schema validation** - Zod or `@caeljs/tsh`; the inferred result lands in the handler's `schema`.
- **Plugin-friendly** - `.multipart()`, `.role()`, `.permission()` and `extend()` keep the chain typed until `.handler(...)`.
- **Route groups** - a path segment wrapped in parentheses (`(protected)`) is organizational only and never reaches the URL, in file-derived and explicit paths alike.

## ❓ How to Use

A simple route (explicit or implicit GET):

```ts
import { Method } from '@asterflow/router'
import { z } from 'zod'

export default Method.type(Method.POST)
  .schema(z.object({ name: z.string(), email: z.string().email() }))
  .handler(({ schema, response }) => {
    return response.created({ message: 'User created', data: { user: schema } })
  })
```

With middlewares (single, array, variadic or several chained `.use()` calls):

```ts
export default Method.type(Method.GET)
  .use([requireAuth])
  .use(roleGuard)
  .handler(({ user, response }) => {
    return response.success({ message: 'Profile loaded', data: { id: user.id } })
  })
```

A group with `Router` - every route inherits the group's middlewares:

```ts
import { Router, Method } from '@asterflow/router'

export const users = new Router({ path: '/users', use: [requireAuth] })

export default users.type(Method.GET)
  .handler(({ user, response }) => {
    return response.success({ message: 'Profile loaded', data: { id: user.id } })
  })
```

`group.type(...)` leaves the route's path empty: with `@asterflow/fs` it is filled from the file's location, and without it the route is refused at startup (a warning is logged and the route is not registered). Use `group.path('update')` when the path must be explicit.

`.use(...)`, `.schema(...)`, `.extend(...)` and plugin methods only exist before `.handler(...)` finalizes the route.

Both examples use `export default`: that is what `app.controller(route)` expects and what `@asterflow/fs` looks for in every route file.

## 🔗 Related Packages

- [asterflow](https://www.npmjs.com/package/asterflow) - core framework, depends on this package to register and run routes
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - request abstraction; this package imports its `Request`/`AsterRequest` types for route and middleware handlers
- [@asterflow/fs](https://www.npmjs.com/package/@asterflow/fs) - filesystem-based routing plugin, builds routes with `Method`/`Router`
- [@asterflow/multipart](https://www.npmjs.com/package/@asterflow/multipart) - multipart upload plugin, extends `Method` routes

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
