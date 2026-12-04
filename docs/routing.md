# Routing

## One route

A route is a `Method`. It can be a chain of steps closed by `.handler()`, or one object with the same names:

```ts
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'

const read = new Method({ path: '/posts/:id.number' })
  .handler(({ url, response }) => response.success(url.getParams()))

const write = new Method({ path: '/posts/:id.number' })
  .type([Method.PUT, Method.PATCH])
  .handler(({ request, response }) => response.success({ method: request.getMethod() }))

const remove = new Method({
  path: '/posts/:id.number',
  type: Method.DELETE,
  handler: ({ response }) => response.noContent()
})

const app = new AsterFlow().controller(read).controller(write).controller(remove)

console.assert(app.routes.match('GET', '/posts/7')?.params.id === 7)
console.assert(app.routes.match('DELETE', '/posts/7') !== undefined)
console.assert(app.routes.match('POST', '/posts/7') === undefined)
```

- The options are `path`, `name`, `type`, `use`, `params`, `query`, `schema` and `handler`. `type` and `use` take one value or a list. Both forms have the same types, and can be mixed: the steps exist while there is no handler.
- The steps of plugins, such as `.multipart()`, only exist in the chain.
- Without `type` a route answers `GET`. The verbs are `get`, `post`, `put`, `delete`, `options`, `head`, `patch` and `all`.
- `HEAD` uses the `GET` route when there is no `head` route. A route for the exact verb wins over `all`.
- Every step returns a **new** route and leaves the original unchanged, so a base can be shared. Ignoring the result of a step loses it.
- A route without a path is refused with a warning, unless [`@asterflow/fs`](../plugins/fs/README.md) takes the path from its file.

## Path syntax

| Syntax | Matches | Handler |
| --- | --- | --- |
| `/about` | exactly that path | |
| `/users/:id` or `/users/[id]` | one segment | `params.id: string` |
| `/users/:id.number` | one segment | `params.id: number`; other values answer `400 AST_ERROR` |
| `/posts/:status.enum[draft,live]` | one segment with the listed values, separated by commas | `params.status`, an array; other values answer `400 AST_ERROR` |
| `/docs/[...slug]` | one or more segments | `params.slug`, an array |
| `/blog/[[page]]` | zero or one segment; it goes last | `params.page` may be missing |
| `/docs/[[...slug]]` | zero or more segments | `params.slug`, an empty array when there are none |
| `/assets/*` | one or more segments | nothing is captured: use `/assets/[...path]` to receive the segments, or `request.getTarget()` |
| `/search/:kind?page.number=1&~q` | `/search/posts`, `/search/posts?q=x` | `url.getSearchParams()`: `page` defaults to `1`, `q` is optional |
| `/(admin)/users` | `/users` | a group in parentheses is never part of the URL |

The types after the dot are `string`, `number`, `boolean`, `array` and `enum[a,b]`. Nothing may follow a wildcard or a catch-all.

Static segments are compared with the path as the client sent it, percent-encoded. Declare `/café` as `/caf%C3%A9` and a space as `%20`: `new Method({ path: encodeURI('/café') })`. [`@asterflow/fs`](../plugins/fs/README.md) encodes file names by itself. Parameter values arrive decoded.

```ts
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'

const search = new Method({ path: '/search/:kind?page.number=1&~q' })
  .handler(({ url, response }) => response.success(url.getSearchParams()))

await new AsterFlow().controller(search).listen({ port: 3000 })

const response = await fetch('http://localhost:3000/search/posts?q=router')
console.assert(await response.text() === '{"q":"router","page":1}')
```

## Which route wins

A static segment wins over a parameter. If the static branch does not lead to a route, the lookup goes back and tries the parameter:

```ts
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'

const app = new AsterFlow()
  .controller(new Method({ path: '/users/:id' }).handler(({ response }) => response.success({})))
  .controller(new Method({ path: '/users/admin/settings' }).handler(({ response }) => response.success({})))

console.assert(app.routes.match('GET', '/users/admin/settings')?.entry.path === '/users/admin/settings')
console.assert(app.routes.match('GET', '/users/admin')?.entry.path === '/users/:id')
```

## Conflicts

Under one parent there can be only **one** kind of parameter segment. Reminist 2.0, the router of AsterFlow 3.0, refuses a dynamic segment next to one that accepts anything, because both match the same requests:

| Refused pair | Why |
| --- | --- |
| `/files/:name` and `/files/*` | `/files/a` matches both |
| `/files/:name` and `/files/[...path]` | `/files/a` matches both |
| `/files/[...path]` and `/files/*` | both accept everything |
| `/files/[[name]]` and any of `:name`, `[...path]`, `[[...path]]` or `*` there | `/files/a` matches both |
| `/users/:id` and `/users/:name/posts` | the same segment has two names |

The second `app.controller()` throws an error that names both routes, for example:

```text
[Reminist] Cannot add get "/files/*": it conflicts with "/files/:name". Under "/files", "*" (wildcard)
and ":name" (dynamic) match the same requests, and a parent accepts only one parameter segment.
Keep only one of them, or move one under its own static segment, such as "/files/all/*".
```

The fix is to keep only the wider route and decide in its handler, or to give one of them its own static segment. The rule applies per verb: `GET /files/:name` and `POST /files/*` can coexist.

The same verb and path twice also throws: `Route already registered: GET /users`.

## Groups

A `Router` shares a prefix and middlewares. `path()` starts a route of the group:

```ts
import { AsterFlow } from 'asterflow'
import { Method, Middleware, Router } from '@asterflow/router'

const audit = new Middleware({
  name: 'audit',
  onRun: ({ next }) => next({ startedAt: Date.now() })
})

const users = new Router({ path: '/users', use: [audit] })

users.path('/').handler(({ startedAt, response }) => response.success({ startedAt }))
users.path('/:id').type(Method.DELETE).handler(({ response }) => response.noContent())

const app = new AsterFlow().controller(users)
console.assert(app.routes.list().length === 2)
```

`controller()` adds finished routes to a group, so each route can have its own file. A route without a path answers at the prefix:

```ts
import { AsterFlow } from 'asterflow'
import { Method, Router } from '@asterflow/router'

const listUsers = new Method().handler(({ response }) => response.success([]))
const removeUser = new Method({ path: '/:id' }).type('delete').handler(({ response }) => response.noContent())

const users = new Router({ path: '/users' }).controller(listUsers, removeUser)

const app = new AsterFlow().controller(users)
console.assert(app.routes.match('GET', '/users')?.entry.path === '/users')
console.assert(app.routes.match('DELETE', '/users/7')?.entry.path === '/users/:id')
```

`new Router({ path: '/users', controllers: [listUsers, removeUser] })` is the same. The [router README](../packages/router/README.md#one-file-per-route) has the rules for middlewares and nested groups.

`app.group({ basePath: '/v1', controllers: [users, health] })` registers several routes under one base path. For common middlewares too, use a `Router`.

### Types of the registered routes

`InferRoutesContext<typeof app.routes>` has the routes of the app by path, with their verbs, middlewares and responses. It includes the routes given to `controller()` of a `Router`, and those of nested groups. A path with several verbs has the union of its entries:

```ts
import { AsterFlow, type InferRoutesContext, type RouteResponses } from 'asterflow'
import { Method, Router } from '@asterflow/router'

const listUsers = new Method().handler(({ response }) => response.success([{ id: 1 }]))
const createUser = new Method().type('post').handler(({ response }) => response.created({ id: 2 }))

const app = new AsterFlow().controller(new Router({ path: '/users' }).controller(listUsers, createUser))

type Users = InferRoutesContext<typeof app.routes>['/users']
type Created = RouteResponses<Extract<Users, { methods: readonly ['post'] }>['route']>
export const created: Created = { status: 201, body: { id: 2 } }
```

TypeScript cannot change the type of `users` when `users.path('/me')` runs in another statement. `app.controller(users)` then only knows the prefix and the middlewares of those routes. To keep everything, register the routes started with `path()` themselves; they already have the prefix and the middlewares of the group (`path('/')` is the prefix itself):

```ts
import { AsterFlow } from 'asterflow'
import { Router } from '@asterflow/router'

const users = new Router({ path: '/users' })
const me = users.path('/me').handler(({ response }) => response.success({ id: 1 }))
const stats = users.path('/stats').handler(({ response }) => response.success({ total: 1 }))

const app = new AsterFlow().group({ basePath: '/', controllers: [me, stats] })
console.assert(app.routes.match('GET', '/users/me') !== undefined)
```

A `Router` without a `path` may take its prefix from a file (`@asterflow/fs`), so its routes have an open path in the types. Without that plugin, write `path: '/'` to get the exact one.

A route of `users.type('get')` has no path of its own: give it to `controller()` of another group, or use `path('/')`.

For hundreds of routes, one `app.group({ basePath: '/', controllers: [...] })` is much faster to check than a long chain of `controller()`.

An exact path only lists the routes whose path is known: with `GET /users` registered by itself and `POST /users` started with `users.path('/')`, the type of `/users` has the `GET`.

Use one form per group: when a `Router` has routes of both `controller()` and `path()`, its type only lists the first ones.

## Files as routes

With `@asterflow/fs` the path comes from the file, and the route does not declare it: `src/routes/users/$id.ts` is `/users/:id` and `src/routes/(admin)/stats/index.ts` is `/stats`. See [its README](../plugins/fs/README.md) for the conventions, and [the CLI](../packages/cli/README.md) for `asterflow generate` and its `--check` mode for CI.

## Reading a registered route

A route exposes only its builder steps. Plugins and tools read the rest with `RouteInspector`:

```ts
import { Method, RouteInspector } from '@asterflow/router'

const route = new Method({ path: '/users', name: 'list users' }).handler(({ response }) => response.success({}))
const definition = RouteInspector.inspect(route)
console.assert(definition.path === '/users' && definition.methods[0] === 'get')
```
