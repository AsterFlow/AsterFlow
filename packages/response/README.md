<div align="center">

# @asterflow/response

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=packages%2Fresponse&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/response?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Type-safe HTTP response builder with status-code helpers, header/cookie management, and binary file responses.

## 📦 Installation

```bash
bun install @asterflow/response
```

### ✨ Features

- **Typed status codes** — `response.status(code)` narrows the accepted body type to what that code expects
- **Shorthand helpers** — `success`, `created`, `noContent`, `badRequest`, `unauthorized`, `forbidden`, `notFound`, `validationError`, `internalServerError`
- **Standard error body** — every error answers `{ error, code, message, details? }`: `error` is the canonical label of the status, `code` says what went wrong
- **JSON responses** — `.json(data)` sends the body and sets `Content-Type: application/json`
- **Binary/file responses** — `.file(data, contentType?)` sends a `Uint8Array` as raw bytes; without a `contentType`, it's detected from the data's magic bytes (PNG, JPEG, GIF, PDF, BMP, ICO, GZIP, ZIP, WEBP), falling back to `application/octet-stream`
- **Headers and cookies** — `setHeader`/`setCookie`, each chainable and reflected in the response's type
- **Streaming responses** — `.stream(source, { contentType?, length? })` sends a `ReadableStream`, an `AsyncIterable<Uint8Array | string>` (async generator, Node `Readable`) or a `Blob`/`Bun.file()` without buffering it
- **Before-flush view** — `getOutgoing()` returns the final `{ status, headers, body }` (with `serialize()` mixins such as CORS and cookies applied) so a plugin can wrap the body; `getHeader()`/`removeHeader()` edit headers case-insensitively
- **Runtime conversion** — `toResponse()` for the standard Web `Response`, `toServerResponse(res)` for Node's `http.ServerResponse`
- **Identity check** — `isAsterResponse(value)` tells a response apart from any other object, using a `Symbol.for` marker: it survives bundling/minification and works even when two copies of this package are installed

## ❓ How to Use

```ts
import { AsterResponse } from '@asterflow/response'

const response = new AsterResponse()
  .status(201)
  .setHeader('X-Request-Id', 'abc123')
  .json({ id: 1, name: 'User' })
```

Sending a file works the same way — pass the bytes, and the content type is sniffed automatically if you don't already know it:

```ts
import { readFile } from 'fs/promises'
import { AsterResponse } from '@asterflow/response'

const data = await readFile('avatar.png')
const response = new AsterResponse().file(data) // Content-Type: image/png
```

Convert the finished response for whichever runtime you're on: `response.toResponse()` or `response.toServerResponse(res)`.

## 🌊 Streaming

`.stream()` accepts any of these bodies and never reads them into memory:

| Source | Example |
| --- | --- |
| `ReadableStream<Uint8Array>` | `fetch(url).then((r) => r.body!)` |
| `AsyncIterable<Uint8Array \| string>` | an `async function*`, a Node `Readable` (`fs.createReadStream`) |
| `Blob` | `new Blob([...])`, `Bun.file('big.mp4')` (sent with sendfile on Bun) |

```ts
import { AsterResponse } from '@asterflow/response'

async function* events() {
  yield 'data: hello\n\n'
  yield 'data: world\n\n'
}

new AsterResponse().stream(events(), { contentType: 'text/event-stream' })
new AsterResponse().stream(Bun.file('./report.pdf')) // Content-Type and Content-Length from the file
```

- `Content-Type` is `options.contentType`, else `blob.type`, else the `Content-Type` already set on the response (any casing; only one key is kept), else `application/octet-stream`. `Content-Length` is `options.length`, else `blob.size` when it is greater than zero; a previous `Content-Length` is always removed first.
- Replacing a body never leaves stale headers behind: `send()`/`json()`/`file()` over a different body drop `Content-Length`, and also drop the `Content-Type` that `stream()` picked by itself (not one you passed or set).
- `toResponse()` hands the stream to the Web `Response` (async iterables are adapted pull-by-pull, so backpressure is kept). `toServerResponse(res)` pipes it with `stream.pipeline` and returns a `Promise` that resolves when the body was fully sent; plain bodies stay synchronous and return `undefined`.
- Once the headers are out, a failing source or a client that disconnects can no longer become a 500: `toServerResponse` rejects with `ResponseStreamError` (`aborted: true` when the client left), the source is destroyed/cancelled, and the adapter only logs it. `toResponse({ onStreamError })` does the same for the Web path: when an async iterable throws, the callback receives a `ResponseStreamError` and the stream is errored, so the client sees an aborted body instead of a clean end (the Bun and Fastify adapters pass their logger here; Bun itself also prints the error to stderr).
- A null-body status (`101`, `103`, `204`, `205`, `304`) or a `HEAD` request cancels the source and sends no body. `toServerResponse` reads the method from the request; `toResponse({ method })` takes it as an option (the Bun and Fastify adapters pass it).
- `toServerResponse` waits for a source that is still opening — a pending `fs.createReadStream` (until `'ready'`) or a `Bun.file()` (`exists()`) — before writing the headers. If it fails (`ENOENT`), the promise rejects with that error, nothing was sent and the adapter answers the standard 500. Other sources (generators, `ReadableStream`) are **not** read ahead: one that fails on its very first read still sends the `200` headers followed by a cut-off body (the first chunk is not pre-read on purpose, so server-sent events and long polls flush their headers right away). Validate the source before calling `stream()` - a static-file plugin should `stat`/open the file first and answer `404` itself - or pull the first chunk yourself and re-yield it.
- `send()` with a stream body is also detected (any `ReadableStream`, `Blob` or object with `Symbol.asyncIterator`), so `send(blob)` no longer becomes `"{}"`.

Plugins that rewrite the body (compression) read the outgoing parts with `getOutgoing()` in an `onSend` hook and swap **only the body, in place**, with `replaceBody()`. Do not build a new `AsterResponse` from the parts: `context.header` holds one value per name, so several `Set-Cookie` lines (and per-instance state such as the cookie plugin's store) would be lost, and the `serialize()` mixins would run again on top of headers they already produced.

```ts
Plugin.create({ name: 'compression' }).on('onSend', ({ response }) => {
  const { headers, body } = response.getOutgoing()
  if (body === null || headers.has('content-encoding')) return
  const source = typeof body === 'string' || body instanceof Uint8Array ? new Blob([body]).stream() : ResponseStream.toWeb(body)
  const gzip = (source instanceof Blob ? source.stream() : source).pipeThrough(new CompressionStream('gzip'))
  response.replaceBody(gzip).setHeader('Content-Encoding', 'gzip').setHeader('Vary', 'Accept-Encoding')
})
```

`replaceBody(body, { contentType?, length? })` keeps the status, the headers and the cookies, always removes the old `Content-Length`, and sets the new one only from `length`. A stream body follows the `stream()` rules (the current `Content-Type` is kept); a plain body keeps the current `Content-Type` unless `contentType` is given.

`getOutgoing()` runs `serialize()` (with its mixins) and the transport runs it again at send time, so `serialize()` mixins must be idempotent (set headers, never append blindly).

## 🚨 The error body

Every error in the framework — the core (404, failed schema, unhandled
exception), the adapters and the official plugins — answers the same body:

```json
{
  "error": "UNSUPPORTED_MEDIA_TYPE",
  "code": "INVALID_MIME_TYPE",
  "message": "Field \"avatar\" has unsupported MIME type: text/plain",
  "details": { "field": "avatar", "mimeType": "text/plain" }
}
```

- `error` — canonical label of the HTTP status (`BAD_REQUEST`, `UNAUTHORIZED`,
  `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `PAYLOAD_TOO_LARGE`,
  `UNSUPPORTED_MEDIA_TYPE`, `VALIDATION_ERROR`, `INTERNAL_SERVER_ERROR`, ...).
- `code` — the specific code of the error (`INVALID_MIME_TYPE`,
  `ROUTE_NOT_FOUND`, `VALIDATION_FAILED`, ...).
- `message` — human readable message.
- `details` — optional context (field, mimeType, validation issues, ...).

The label always comes from the status, so it is never out of sync. The
`HttpErrorBody.create()` builds it (the old `errorBody()` function is deprecated and only delegates to it); `HttpErrorBody.label()` maps a status to its label and `HttpErrorBody.internal(err)` builds the unhandled-exception 500 (the reason only goes in `details` outside production):

```ts
import { HttpErrorBody } from '@asterflow/response'

HttpErrorBody.label(415) // 'UNSUPPORTED_MEDIA_TYPE'

response.unauthorized(HttpErrorBody.create(401, 'INVALID_TOKEN', 'Token inválido ou expirado'))
```

The success body follows the same idea: `{ message, data }`.

## 🔗 Related Packages

- Depended on by [@asterflow/adapter](https://www.npmjs.com/package/@asterflow/adapter) — builds error responses and passes `AsterResponse` to its runtime adapters
- Depended on by [@asterflow/multipart](https://www.npmjs.com/package/@asterflow/multipart) — returns `AsterResponse` errors for malformed multipart requests
- Depended on by [asterflow](https://www.npmjs.com/package/asterflow) — the core framework's request handler works with `AsterResponse`

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).

## Status sem corpo

`notModified()` (304) e `payloadTooLarge(body)` (413). Para 101/103/204/205/304, `serialize()` devolve `body: null` e não define o `Content-Type` padrão (um definido pelo usuário segue). Em `HEAD` pelo Node o `Content-Length` do GET é mantido e o corpo não é escrito.

## Cabeçalhos repetidos (`appendHeader`/`appendCookie`)

`setCookie(name, value)` guarda um cookie por nome. Para mandar várias linhas `Set-Cookie`, inclusive com o mesmo nome e `Path`/`Domain` diferentes (RFC 6265 §4.1), use `appendCookie(linha)` ou `appendHeader(nome, valor)`. Cada `Set-Cookie` sai numa linha própria nos adapters Node, Bun, Express e Fastify. As linhas saem depois de `context.header` e `context.cookies`. `getHeaderLines(nome)` as lista, e `removeHeader(nome)` também as remove. Elas ficam fora de `context`: uma `AsterResponse` nova não as herda.

```ts
response.appendCookie('sid=a; Path=/a').appendCookie('sid=b; Path=/b')
```

**Precedência entre `setCookie` e `appendCookie`:** as duas APIs não se enxergam. `setCookie(nome)` substitui só o que está em `context.cookies[nome]`, e `appendCookie` só acrescenta linhas. Usar as duas para o mesmo nome manda **duas** linhas `Set-Cookie` (primeiro a de `setCookie`, depois as de `appendCookie`), e o navegador fica com a última que casar com o mesmo (nome, domínio, path). Para um nome, escolha uma das duas; `removeHeader('set-cookie')` limpa as linhas acrescentadas.

`stream(Bun.file(p).slice(a, b))` funciona no adapter Node: a fatia reporta `exists() === false`, então `ready()` confere com `stat()`, que acusa o ENOENT real.

Corpo com file descriptor: `(await fs.promises.open(p)).createReadStream({ start, end })` pode ser passado a `stream()`. O `autoClose` fecha o descriptor no fim, e um envio abortado destrói o stream, o que também o fecha. Não é preciso reabrir o arquivo pelo caminho.

## `locals`, linhas com identificador e `setCookie` com atributos (rodada 3)

- `response.locals`: armazenamento tipado por resposta. Plugins declaram chaves com `declare module '@asterflow/response' { interface ResponseLocals { ... } }`.
- `addHeaderLine(name, value)` devolve um `HeaderLine` (`name`, `value`, `active`, `replace(value)`, `remove()`). `replaceHeaderLine(line, value)` e `removeHeaderLine(line)` fazem o mesmo pela resposta. A identidade é a da linha, não a do valor. Uma linha já removida (inclusive por `removeHeader(nome)`) devolve `false`. Cabeçalhos de enquadramento lançam `TypeError`. `headerLines` continua protegido e com o mesmo formato de tuplas.
- `setCookie(name, value, options)`: serializa e valida com `CookieSerializer` (nome token, valor `cookie-octet`, `Max-Age` inteiro, `SameSite=None` e `Partitioned` exigem `Secure`, regras de `__Secure-` e `__Host-`), e lança `CookieError`. Indexado por `(nome, domínio, path)`: repetir a chave troca a linha. `setCookie(name, value)` sem options funciona como antes (`context.cookies`).

## `FileBody`: corpo dono do descritor (rodada 3)

`FileBody.open(path, { start?, end? })` abre o arquivo uma vez (`FileHandle`) e expõe `size`, `path`, `fd` e `closed`. `FileBody.fromHandle(path, handle, range?)` assume um handle já aberto. É um `AsyncIterable<Uint8Array>` com `destroy()`, então `response.stream(body, { length: body.size })` funciona nos 4 adapters. O fd é liberado no fim do envio, no abort do cliente (`createReadStream` com `autoClose`) e quando a resposta descarta o corpo (`HEAD`, 204/304, via `destroy()`). `close()` é idempotente. Bun: o sendfile do `Bun.serve` só vale para `Bun.file(path)`; um `FileBody` no Bun é enviado em streaming. Para sendfile, use `response.stream(Bun.file(body.path))` e `await body.close()`.

- `close()` resolve só depois que o fd foi liberado (com stream iniciado, no `'close'` dele); `closed` só vira `true` nesse momento.
- Faixa inválida (negativa, não inteira, `start > end` ou `start` além do fim do arquivo) faz `open`/`fromHandle` lançar `RangeError` (e fechar o handle); o plugin static pode responder 416. `FileBody.checkRange(start, end, total)` faz a mesma validação.
- `size` é um retrato do `stat()` na abertura: se o arquivo for truncado durante o envio, a resposta termina antes do `Content-Length` e a conexão é encerrada.
- Entregue a `response.file()`/`stream()`, o fd é liberado mesmo se o handler lançar depois, porque a resposta de erro troca o corpo e `send()` destrói o FileBody órfão. Um `FileBody` aberto e nunca entregue à resposta não é liberado sozinho: use `try/finally { await body.close() }`. `body.whenClosed` é uma promise que resolve quando o fd foi liberado e nunca rejeita.

## `response.file(FileBody)` e `setCookie` (rodada 4)

- `response.file(body: FileBody, contentType?)` equivale a `stream(body, { length: body.size, contentType })`. A resposta passa a ser dona do fd: ele é liberado no fim do envio, no abort do cliente, em `HEAD`/204/304 e também quando o corpo é trocado por outro `send()` antes do envio (o "FileBody órfão"). `destroy()`/`close()` nunca rejeitam.
- Bun (1.4.0, verificado): `new Response(Bun.file(fd))` **não** fecha o fd (continua aberto depois do envio, e não há evento de fim para fechá-lo) e `Bun.file(fd).slice(a, b)` ignora a faixa (envia o arquivo inteiro com o `Content-Length` total). Por isso um `FileBody` no Bun é enviado em streaming pelo fd, não por `Bun.file(fd)`.
- Bun.serve mantém o `Content-Length` de um corpo em streaming só quando o stream termina no primeiro `pull` (corpos muito pequenos). Um stream que precisa de mais leituras (um `fs.ReadStream`, inclusive de um fd, ou qualquer fonte com espera entre pedaços) sai em `Transfer-Encoding: chunked`, sem `Content-Length`, em 200 e 206. `HEAD` não é afetado (o core responde sem corpo e com o `Content-Length`). Limitação do Bun, fixada em `test/core-runtime-round17.test.ts`.
- `setCookie`: 3 argumentos depois de 2 remove a entrada de `context.cookies` (a linha com atributos vence). 2 argumentos depois de 3 mantém as duas linhas `Set-Cookie`, como sempre (o navegador fica com a última). Para substituir, use `replaceCookie(name, value)` (aditivo): remove a linha de mesmo nome sem `domain`/`path` e grava em `context.cookies`. Linhas com `path`/`domain` explícitos continuam. Uma versão intermediária desta rodada fazia a substituição no próprio `setCookie` de 2 argumentos; isso foi revertido para não mudar a saída de quem já usa a API.
