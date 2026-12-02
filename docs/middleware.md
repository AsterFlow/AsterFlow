# Middleware

A middleware runs before the handler. It continues with `next(values)`, and the values become arguments of the handler, or it returns a response, which ends the request.

```ts
import { AsterFlow } from 'asterflow'
import { Method, Middleware } from '@asterflow/router'
import { HttpErrorBody } from '@asterflow/response'

const tokens = new Map([['secret-token', { id: 7, name: 'Ada' }]])

export const requireUser = new Middleware({
  name: 'requireUser',
  onRun({ request, response, next }) {
    const user = tokens.get(request.getHeaders().authorization?.replace('Bearer ', '') ?? '')
    if (!user) return response.unauthorized(HttpErrorBody.create(401, 'INVALID_TOKEN', 'Invalid token'))
    return next({ user })
  }
})

const me = new Method({ path: '/me' })
  .use(requireUser)
  .handler(({ user, response }) => response.success({ name: user.name }))

await new AsterFlow().controller(me).listen({ port: 3000 })

console.assert((await fetch('http://localhost:3000/me')).status === 401)
const answer = await fetch('http://localhost:3000/me', { headers: { authorization: 'Bearer secret-token' } })
console.assert(await answer.text() === '{"name":"Ada"}')
```

## Order

For a matched route the core runs, in this order:

1. the plugin `onRequest` hooks, before the body is read;
2. the body: too large answers `413`, malformed answers `400`;
3. the middlewares, in the order of `use`, those of the `Router` first;
4. the schema: an invalid body answers `422`;
5. the handler;
6. the `onResponse`, `onSend` and `onFinal` hooks.

To refuse a request without reading its body (an API key, a rate limit), use an `onRequest` hook. The official `auth`, `jwt` and `rate-limit` plugins do it there.

## Using what a previous middleware resolved

`context` holds everything the previous middlewares passed to `next()`:

```ts
import { Middleware } from '@asterflow/router'

export const requireAdmin = new Middleware({
  name: 'requireAdmin',
  onRun({ context, response, next }) {
    return context.role === 'admin' ? next({ isAdmin: true as const }) : response.forbidden({
      error: 'FORBIDDEN',
      code: 'ADMIN_ONLY',
      message: 'Administrators only'
    })
  }
})
```

A middleware cannot replace `request`, `response`, `url`, `schema`, `instance` or `plugins`.

## Routes answered by a plugin

A route served by `@asterflow/http-proxy` or `@asterflow/websocket` has no handler of yours, and its middlewares still protect it: they run before the request is forwarded and during the WebSocket handshake. Where a guard could not run, `listen()` fails with an error. A guard is never skipped in silence.

A plugin that answers routes itself uses `MiddlewareRunner.run(route, { request, response, body? })` from `@asterflow/router`. When the result has a `response`, a middleware refused the request and that is what has to be sent.
