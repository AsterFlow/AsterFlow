# Errors

Every error of the core, the adapters and the official plugins has the same JSON body:

```json
{
  "error": "VALIDATION_ERROR",
  "code": "VALIDATION_FAILED",
  "message": "Validation failed",
  "details": { "issues": [{ "path": ["name"], "message": "Required", "code": "invalid_type" }] }
}
```

`error` is the name of the HTTP status, `code` identifies the failure (compare this one), `message` is for people and `details` is optional.

## Codes of the core

| Status | `code` | When |
| --- | --- | --- |
| 400 | `INVALID_BODY` | the body is not valid for its `Content-Type` |
| 400 | `AST_ERROR` | a typed path or query parameter has an invalid value |
| 404 | `ROUTE_NOT_FOUND` | no route for the verb and path |
| 408 | `BODY_TIMEOUT` | the body took too long to arrive |
| 413 | `PAYLOAD_TOO_LARGE` | the body is larger than `maxBodyBytes` |
| 422 | `VALIDATION_FAILED` | the schema refused the body |
| 500 | `INTERNAL_ERROR` | the handler or a plugin threw |

`AST_ERROR` has the name of the parameter in `details.param`. The `error` of a 408 is `REQUEST_TIMEOUT`. The body errors (400, 408 and 413) keep their status when the handler lets them through, and a stream that fails before its first chunk answers 500.

Each plugin README lists its own codes.

## Answering an error

```ts
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'
import { HttpErrorBody } from '@asterflow/response'

const route = new Method({ path: '/orders/:id' })
  .handler(({ url, response }) => response.notFound(
    HttpErrorBody.create(404, 'ORDER_NOT_FOUND', `No order ${url.getParams().id}`)
  ))

await new AsterFlow().controller(route).listen({ port: 3000 })

const answer = await fetch('http://localhost:3000/orders/9')
console.assert(answer.status === 404)
console.assert((await answer.json() as { code: string }).code === 'ORDER_NOT_FOUND')
```

`HttpErrorBody.create` derives `error` from the status, so the two never disagree.

## Throwing

- A thrown `Error` is logged and answers `500 INTERNAL_ERROR`. The reason is in `details.reason` only when `NODE_ENV` is `development` or `test`, read when the error happens.
- A thrown `AsterResponse` is the response. A helper can use it to stop a handler:

```ts
import { AsterFlow } from 'asterflow'
import { AsterResponse, HttpErrorBody } from '@asterflow/response'
import { Method } from '@asterflow/router'

function requireOwner(owner: string, user: string): void {
  if (owner !== user) throw new AsterResponse().forbidden(HttpErrorBody.create(403, 'NOT_OWNER', 'Not yours'))
}

const route = new Method({ path: '/notes/:owner' }).handler(({ url, response }) => {
  requireOwner(url.getParams().owner, 'ada')
  return response.success({ ok: true })
})

await new AsterFlow().controller(route).listen({ port: 3000 })
console.assert((await fetch('http://localhost:3000/notes/bob')).status === 403)
console.assert((await fetch('http://localhost:3000/notes/ada')).status === 200)
```

- In 2.x a thrown error answered 400 with its message. Now a client error has to be an explicit response.

## Startup errors

Configuration mistakes make `controller()`, `use()` or `listen()` throw: conflicting or repeated routes, an unsupported schema, a missing secret, the port in use. `listen()` returns a promise: `await` it, or handle its rejection.
