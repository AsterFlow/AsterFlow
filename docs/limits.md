# Limits

## Request body

| Option of `new AsterFlow()` | Default | Over the limit |
| --- | --- | --- |
| `maxBodyBytes` | 1 MiB | `413 PAYLOAD_TOO_LARGE` |
| `body.timeoutMs` | 30 s for the body to arrive | `408 BODY_TIMEOUT` |

`Infinity` turns `maxBodyBytes` off. It counts the bytes that arrive, so a chunked request without `Content-Length` is limited too, on every adapter. On Bun, a single request or stream that raises the limit above 128 MiB also needs `maxRequestBodySize` in `listen()`; the app option does not.

```ts
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'

const route = new Method({ path: '/notes' })
  .type(Method.POST)
  .handler(({ response }) => response.success({ ok: true }))

await new AsterFlow({ maxBodyBytes: 1024 }).controller(route).listen({ port: 3000 })

const answer = await fetch('http://localhost:3000/notes', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify('x'.repeat(2000))
})
console.assert(answer.status === 413)
```

## Uploads

`@asterflow/multipart` has its own limits, independent of `maxBodyBytes`: 50 MiB for the whole body (`limits.bodyBytes`), 10 MiB per file and 10 files. Files stay in memory unless `fileHandling.keepInMemory` is `false`. The [README](../plugins/multipart/README.md#limits) lists all of them.

## Bodies that are not read

The body of a route that streams it (`rawBody`, used by `@asterflow/http-proxy`) is not buffered nor validated, and `maxBodyBytes` applies to what the route reads with `request.getBodyStream()`, unless the read passes its own limit.

## Closing

`app.close()` waits at most 3 seconds for the requests in progress, on every adapter, and then closes what is left. `close({ graceMs: 10_000 })` changes it, `graceMs: Infinity` waits without a limit and `force: true` does not wait.

## Types

Each `.use()` and `.controller()` adds to the type of the application. In one statement, up to about 100 pairs compile with the default limits of TypeScript. With hundreds of routes, register them in groups with `app.middleware({ basePath, controllers })` or a `Router`; `@asterflow/fs` does it with one list.
