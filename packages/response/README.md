<div align="center">

# @asterflow/response

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=packages%2Fresponse&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/response?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Type-safe HTTP response builder with status-code helpers, header/cookie management, and binary file responses.

## 📦 Installation

`asterflow` installs this package. On its own:

```bash
bun add @asterflow/response@next
```

## ❓ How to use

```ts
import { AsterResponse } from '@asterflow/response'

const response = new AsterResponse()
  .setHeader('X-Request-Id', 'abc123')
  .created({ id: 1, name: 'Ada' })

response.toResponse() // Web Response: 201, application/json
```

In an AsterFlow route, the handler receives `response` and returns it. Outside one, `toResponse()` gives a Web `Response` and `toServerResponse(res)` writes to a Node `ServerResponse`.

## 📤 Send a body

| Method | Sends |
| --- | --- |
| `send(data)` | Objects and arrays as JSON, bytes and streams as they are, the rest as text. `undefined` sends no body |
| `json(data)` | JSON, with `Content-Type: application/json` |
| `file(bytes, type?)`, `file(fileBody, type?)` | A file |
| `stream(source, options?)` | A stream, without buffering it |

`status(code)` sets the status, an integer from 200 to 599; anything else throws `RangeError`. The helpers set the status and the body: `success` (200), `created` (201), `noContent` (204), `notModified` (304), `badRequest` (400), `unauthorized` (401), `forbidden` (403), `notFound` (404), `payloadTooLarge` (413), `validationError` (422), `tooManyRequests` (429), `internalServerError` (500), `serviceUnavailable` (503).

A `Content-Type` that you set is kept, so an object can go out under another JSON type:

```ts
import { AsterResponse } from '@asterflow/response'

const response = new AsterResponse()
response.setHeader('Content-Type', 'application/problem+json').status(400).send({ title: 'Invalid order' })
```

### Declare what a route may answer

```ts
import { AsterResponse } from '@asterflow/response'

const response = new AsterResponse<{ 200: { id: number }, 404: { message: string } }>()

response.success({ id: 1 })
response.notFound({ message: 'No such user' })
// @ts-expect-error 201 was not declared
response.created({ id: 1 })
```

## 🏷️ Headers

`setHeader`, `setHeaders`, `getHeader` and `removeHeader` ignore the casing of the name, and the last write wins. `appendHeader(name, value)` adds a line instead of replacing; `getHeaderLines(name)` lists the lines added.

## 🍪 Cookies

```ts
import { AsterResponse } from '@asterflow/response'

const response = new AsterResponse()
response.setCookie('session', crypto.randomUUID(), { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: 3600 })
response.setCookie('theme', encodeURIComponent('dark blue'))
```

- Names, values and attributes are validated, and an invalid one throws `CookieError`. Values cannot have spaces, quotes, commas, semicolons, backslashes or non-ASCII characters: use `encodeURIComponent()` for text that comes from users.
- The last call wins per name, domain and path. The same name with another path or domain is another cookie.
- Without options it is a session cookie that scripts can read. Do not store a session that way.
- `appendCookie(line)` adds a `Set-Cookie` line that you serialized yourself, with no validation beyond that of the header.

## 📁 Files

`file(bytes)` detects the type from the first bytes (PNG, JPEG, GIF, PDF, BMP, ICO, GZIP, ZIP, WEBP) unless you pass it. `FileBody` sends a file without loading it:

```ts
import { writeFile } from 'node:fs/promises'
import { AsterResponse, FileBody } from '@asterflow/response'

await writeFile('report.txt', 'Sales went up.')

const report = await FileBody.open('report.txt') // or with { start, end }, for a range
const response = new AsterResponse().file(report, 'text/plain')
console.log(await response.toResponse().text())
```

- The file is opened once and the response owns it. It is closed when the response was sent, when the client leaves, and when another body replaces it.
- A `FileBody` that never reaches a response must be closed by you: `await body.close()`.
- A range outside the file throws `RangeError`.
- On Bun, `response.stream(Bun.file(path))` is faster, because Bun can use `sendfile`.

## 🌊 Streaming

```ts
import { AsterResponse } from '@asterflow/response'

async function* events() {
  yield 'data: hello\n\n'
  yield 'data: world\n\n'
}

const response = new AsterResponse().stream(events(), { contentType: 'text/event-stream' })
```

The source can be a `ReadableStream`, an `AsyncIterable` of bytes or text (a generator, a Node `Readable`) or a `Blob` (`Bun.file()`).

- `Content-Type` is `options.contentType`, else the type of the blob, else the one already set, else `application/octet-stream`. `Content-Length` is `options.length`, else the size of the blob.
- The source is read as fast as the client reads.
- When the client leaves, the source is destroyed, even if it is idle.
- The headers go out with the first chunk. `stream(source, { immediate: true })` sends them at once, for a stream that may stay idle; it is the default for `text/event-stream`. A source that fails before its first chunk then cuts the connection instead of answering 500. `Bun.serve`, and Fastify running on Bun, always send the headers with the first chunk: start an event stream with a comment (`': open\n\n'`).
- `HEAD` requests and statuses without a body (204, 304) release the source and send no body. `HEAD` declares a `Content-Length` only when the `GET` has one.
- A chunk must be text or bytes. An object-mode `Readable` (a database cursor) type-checks but fails when it is sent: map each row to text first, such as `JSON.stringify(row) + '\n'`.
- In an app, a source that fails before its first chunk (a missing file, a refused query) becomes a 500. One that fails later gives the client a cut response.
- Outside an app, `toServerResponse()` rejects with the error of the source in the first case and with `ResponseStreamError` in the second. `toResponse()` returns at once and calls `onStreamError`; `toResponse(options, { signal })` returns a promise that waits for the first chunk and rejects as `toServerResponse()` does.
- On Bun, a stream that needs more than one read goes out chunked, without `Content-Length`.

## 🚨 Error body

Every error of the framework and of the official plugins has the same shape:

```json
{
  "error": "UNSUPPORTED_MEDIA_TYPE",
  "code": "INVALID_MIME_TYPE",
  "message": "Field \"avatar\" has an unsupported type: text/plain",
  "details": { "field": "avatar" }
}
```

`error` follows from the status, `code` says what went wrong and `details` is optional. Build yours with `HttpErrorBody`:

```ts
import { AsterResponse, HttpErrorBody } from '@asterflow/response'

new AsterResponse().unauthorized(HttpErrorBody.create(401, 'INVALID_TOKEN', 'The token is invalid or expired'))
```

## 🧩 For plugin authors

To rewrite a body in `onSend`, look at the outgoing parts and replace only the body. Status, headers and cookies stay:

```ts
import { Plugin } from '@asterflow/plugin'
import { ResponseStream } from '@asterflow/response'

export const gzip = Plugin.create({ name: 'gzip' }).on('onSend', ({ request, response }) => {
  const { headers, body } = response.serialize()
  if (body === null || headers.has('content-encoding') || !request.getHeader('accept-encoding')?.includes('gzip')) return
  const source = ResponseStream.isStream(body) ? ResponseStream.toWeb(body) : new Response(body).body!
  const readable = source instanceof Blob ? source.stream() : source
  response
    .replaceBody(readable.pipeThrough(new CompressionStream('gzip')))
    .setHeader('Content-Encoding', 'gzip')
    .appendHeader('Vary', 'Accept-Encoding')
})
```

For real use, install [@asterflow/compression](https://www.npmjs.com/package/@asterflow/compression).

- A stream given to `replaceBody()` takes over the old body, which is expected to be its source. Text or bytes close the old body.
- `serialize()` gives the final status, headers and body, and sending runs it again: a mixin of `serialize()` must be able to run twice.
- `response.locals` is per-response storage, typed with `declare module '@asterflow/response' { interface ResponseLocals { ... } }`.
- `isAsterResponse(value)` recognises a response created by another copy of this package.
- `AcceptEncoding` negotiates an encoding and `MimeTypes` maps file extensions to types.

## ⬆️ Upgrading

See the [migration guide](../../docs/migration/2.x-to-3.0.md) for what changed from 2.x.

## 🔗 Related packages

- [asterflow](https://www.npmjs.com/package/asterflow): the framework
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request): the other half
- [@asterflow/static](https://www.npmjs.com/package/@asterflow/static): serves a folder
- [@asterflow/cookie](https://www.npmjs.com/package/@asterflow/cookie): signed cookies

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
