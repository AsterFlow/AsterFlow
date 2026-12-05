# Plugins

## Using a plugin

```ts
import { AsterFlow } from 'asterflow'
import { corsPlugin } from '@asterflow/cors'
import { helmetPlugin } from '@asterflow/helmet'
import { rateLimitPlugin } from '@asterflow/rate-limit'
import { Method } from '@asterflow/router'

const app = new AsterFlow()
  .use(helmetPlugin)
  .use(corsPlugin, { origin: ['https://app.example.com'] })
  .use(rateLimitPlugin, { limit: 100, window: 60_000 })
  .controller(new Method({ path: '/health' }).rateLimit(false).handler(({ response }) => response.success({ ok: true })))

await app.listen({ port: 3000 })
const answer = await fetch('http://localhost:3000/health', { headers: { origin: 'https://app.example.com' } })
console.assert(answer.headers.get('access-control-allow-origin') === 'https://app.example.com')
console.assert(answer.headers.get('x-content-type-options') === 'nosniff')
```

Register every plugin before `listen()`. Hooks run in registration order, so put what refuses requests (cors, rate limit, authentication) before what reads bodies (multipart), and compression last. An option set to `undefined` keeps its default. `asterflow` is a peer dependency of every plugin: the application and its plugins share one copy.

A route extension such as `.rateLimit()` exists on `Method` once the plugin package is imported somewhere in the project. Like every builder step it returns a new route.

## Official plugins

| Purpose | Package | What it does |
| --- | --- | --- |
| Routing | [`@asterflow/fs`](../plugins/fs/README.md) | routes from files |
| Data | [`@asterflow/multipart`](../plugins/multipart/README.md) | uploads with typed field rules |
| Documentation | [`@asterflow/openapi`](../plugins/openapi/README.md) | OpenAPI 3.1 document and reference page |
| Security | [`@asterflow/cors`](../plugins/cors/README.md) | cross-origin rules, global and per route |
| | [`@asterflow/helmet`](../plugins/helmet/README.md) | security headers and CSP nonces |
| | [`@asterflow/rate-limit`](../plugins/rate-limit/README.md) | request quotas per client |
| | [`@asterflow/csrf`](../plugins/csrf/README.md) | tokens against cross-site requests |
| | [`@asterflow/jwt`](../plugins/jwt/README.md) | signs and verifies JSON Web Tokens |
| | [`@asterflow/auth`](../plugins/auth/README.md) | bearer, API key and custom strategies, roles and scopes |
| State | [`@asterflow/cookie`](../plugins/cookie/README.md) | typed and signed cookies |
| | [`@asterflow/session`](../plugins/session/README.md) | server-side sessions with a pluggable store |
| Real time | [`@asterflow/websocket`](../plugins/websocket/README.md) | WebSocket routes, rooms and broadcast |
| Delivery | [`@asterflow/static`](../plugins/static/README.md) | files of a folder |
| | [`@asterflow/http-proxy`](../plugins/http-proxy/README.md) | reverse proxy |
| | [`@asterflow/compression`](../plugins/compression/README.md) | gzip, brotli, deflate and zstd |

## Writing a plugin

A plugin has a name, a configuration with defaults, values computed from it and hooks:

```ts
import { AsterFlow } from 'asterflow'
import { Plugin } from '@asterflow/plugin'
import { Method } from '@asterflow/router'

const requestId = Plugin.create({ name: 'request-id' })
  .config({ header: 'X-Request-Id' })
  .extends(({ context }) => ({ requestIdHeader: () => context.header }))
  .on('onSend', ({ response, context }) => {
    response.setHeader(context.header, crypto.randomUUID())
  })

const app = new AsterFlow()
  .use(requestId, { header: 'X-Trace' })
  .controller(new Method({ path: '/' }).handler(({ response }) => response.success({})))

console.assert(app.requestIdHeader() === 'X-Trace')
await app.listen({ port: 3000 })
console.assert((await fetch('http://localhost:3000/')).headers.get('x-trace')?.length === 36)
```

| Step | Effect |
| --- | --- |
| `.config(defaults)` | options of `app.use(plugin, options)`, with their defaults |
| `.requires<{ secret: string }>()` | options without a default: leaving one out does not compile |
| `.decorate(key, value)` / `.derive(key, fn)` | fixed or computed values in `context` |
| `.extends(({ instance, context, logger }) => ({ ... }))` | members added to the application |
| `.state<{ hits: number }>()` | type of the per-application `state` |
| `.on(event, handler, options?)` | a hook |
| `.mixin(...)` | changes a framework class, for this application only |

Steps return a new plugin, so a plugin can be exported, extended and reused safely. The [package README](../packages/plugin/README.md) covers mixins and state.

## Hooks

Every hook receives one object with `instance`, `context`, `logger`, `state` and `plugin`.

| Hook | Also receives | Runs |
| --- | --- | --- |
| `beforeInitialize` | | in `listen()`, before the server starts |
| `afterInitialize` | | in `listen()`, after it started |
| `onRequest` | `request`, `response`, `router?`, `match?` | on every request, 404 included, before the body is read. Returning a response ends the request |
| `onResponse` | the same | after a matched route answered, also without its handler: `400 INVALID_BODY`, `413`, `422` or a middleware that refused. Not after a 404, an invalid path parameter, a response of `onRequest` or an error thrown by the route |
| `onSend` | `request`, `response`, `router?` | before every response is sent, errors included. Returning a response replaces it |
| `onFinal` | the same and `error?` | after the response was sent, to observe |
| `beforeClose`, `onClose` | | in `close()`, before and after the server stops |

`router` is `undefined` when no route matched: check it before reading the route.

Hooks of one event run by `order` (`'first'`, the default, or `'last'`), then `priority` (higher first), then registration. `{ final: true }` makes an `onSend` hook run after all the others.

`beforeClose` and `onClose` run every hook even when one fails. `close()` then rejects with the error, or with an `AggregateError` when several failed.

## Adding a step to the routes

`RouteInspector.addMethod` adds a step to the route builder and `RouteInspector.extend` returns the new route with the data. A hook reads it from the matched route:

```ts
import { AsterFlow } from 'asterflow'
import { Plugin } from '@asterflow/plugin'
import { Method, RouteInspector, type DefaultMethodProps, type MethodProps } from '@asterflow/router'

declare module '@asterflow/router' {
  interface RouteExtensions {
    cacheFor?: number
  }
  interface MethodClass<Props extends MethodProps = DefaultMethodProps> {
    /** Sends `Cache-Control: max-age` with the answers of the route. */
    cacheFor(seconds: number): MethodClass<Props>
  }
}

RouteInspector.addMethod('cacheFor', function (seconds: number) {
  return RouteInspector.extend(this, { cacheFor: seconds })
})

const cacheControl = Plugin.create({ name: 'cache-control' })
  .on('onResponse', ({ router, response }) => {
    const seconds = router?.definition.extensions.cacheFor
    if (seconds !== undefined) response.setHeader('Cache-Control', `max-age=${seconds}`)
  })

const route = new Method({ path: '/rates' })
  .cacheFor(60)
  .handler(({ response }) => response.success({ usd: 1 }))

await new AsterFlow().use(cacheControl).controller(route).listen({ port: 3000 })
console.assert((await fetch('http://localhost:3000/rates')).headers.get('cache-control') === 'max-age=60')
```

## Rules for a published plugin

- Declare `asterflow` as a peer dependency, and validate the schemas of the routes with `SchemaValidator` of `@asterflow/router`: they are Standard Schemas, so you need no schema library.
- Validate schemas with [`SchemaValidator`](schemas.md#validating-outside-a-route).
- If the plugin answers a route by itself, run its [middlewares](middleware.md#routes-answered-by-a-plugin) first.
- If it reads the body as a stream, set `rawBody` on the route with `RouteInspector.extend(route, { rawBody: true })` and put a limit on what it reads.
- Refuse a bad configuration in `beforeInitialize`, so that `listen()` fails.
