<div align="center">

# @asterflow/request

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=packages%2Frequest&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/request?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Wraps the native request object of Bun, Node, Express, or Fastify into one typed `AsterRequest`, so the rest of AsterFlow reads requests the same way regardless of runtime.

## 📦 Installation

```bash
bun install @asterflow/request
```

### ✨ Features

- **`AsterRequest`** - a single class with `getBody()`, `getHeaders()`, `getMethod()`, `getPathname()`, and a parsed `url` (from `@asterflow/url-parser`), no matter which runtime produced it.
- **Runtime factories** - `createBunRequest`, `createNodeRequest`, `createExpressRequest`, and `createFastifyRequest` each adapt their native request object into an `AsterRequest`.
- **Body parsing per runtime** - Bun and Node read and parse the raw body (JSON or `x-www-form-urlencoded`); Express and Fastify reuse the body their own middleware already parsed.
- **`.extend(extension)`** - attaches extra typed properties to a request instance (used by plugins like multipart to add parsed file data) and returns the widened type.
- **Raw body stream** - `getBodyStream()` returns the request body as a `ReadableStream<Uint8Array>` (for proxies and uploads), or `null` when it was already consumed.
- **Client address** - `getIp()` returns the socket peer address; it never reads `X-Forwarded-For` (trust-proxy policy belongs to plugins).
- **Typed by `Runtime`** - `AsterRequest<Drive>` is generic over the `Runtime` enum from `@asterflow/adapter`, so `raw` is typed as the correct native request for that runtime.

## ❓ How to Use

Adapt a native request to `AsterRequest` and read from it the same way regardless of runtime:

```ts
import { createBunRequest } from '@asterflow/request'

Bun.serve({
  async fetch(req) {
    const request = createBunRequest(req)

    const body = await request.getBody()
    const { pathname } = request.url // parsed by @asterflow/url-parser
  }
})
```

Swap the factory and the rest of the code stays the same:

```ts
import { createExpressRequest } from '@asterflow/request'
// const request = createExpressRequest(req)
```

## 🌊 Body stream and client IP

`getBodyStream()` and `getIp()` exist on every `AsterRequest`. Custom `RequestAbstract` bases may omit them (they are optional): the request then answers `null` / `undefined`.

| Runtime | `getBodyStream()` | `getIp()` |
| --- | --- | --- |
| Bun | `request.body` (the original stays readable because `getBody()` reads a clone); `null` once `bodyUsed` | `server.requestIP(request)` (pass the `Bun.Server` as the third argument of `createBunRequest`; without it, `undefined`) |
| Node | the bytes cached by `getBody()` if it ran first; otherwise a live stream over `req` | `req.socket.remoteAddress` |
| Express | a live stream over `req`; `null` when a body parser (`express.json()`) already consumed it, so mount streaming routes without one | `req.socket.remoteAddress` (not `req.ip`) |
| Fastify | a live stream over `request.raw`; `null` when a content-type parser consumed it. For streaming, call `fastify.removeAllContentTypeParsers()` and `fastify.addContentTypeParser('*', (req, payload, done) => done(null))` before `app.listen()` (see the adapter README) | `request.raw.socket.remoteAddress`, like the other adapters. Fastify's own `request.ip` (which honours `trustProxy`) is still on `asterRequest.raw.ip` |

Node specifics: the body bytes are read once and cached, so calling `getBody()` twice returns the same value (it used to return `{}` the second time). If `getBodyStream()` runs first it claims the stream, and a later `getBody()` resolves `{}` right away instead of waiting for data that will never come.

Cancelling the stream (for example, a proxy whose upstream failed) never destroys the `IncomingMessage`: the rest of the body is drained and discarded, so the socket stays usable and the plugin can still answer `502`. Draining stops at `IncomingBody.drainLimit` bytes (64 KiB by default, writable): past that the message is destroyed and the connection closed, so an endless chunked upload cannot keep the server reading. Chunks that are slices of a larger (pooled) Node buffer are copied before being enqueued; whole buffers are passed without a copy. Node headers are normalized by `HeaderMap.flatten()` (lower-case names, repeated values joined with `, `).

### Who reads the body first

The core calls `getBody()` before middlewares and the handler. On Node that buffers the whole body (a later `getBodyStream()` replays the buffered bytes); on Bun it reads a clone, which tees and buffers it. A truly unbuffered stream is available in two places:

- an `onRequest` hook (runs before the core reads anything), or
- a route marked with the `rawBody` extension: the core then skips `getBody()`, and the handler receives `schema: undefined` and reads `request.getBodyStream()` itself. Middlewares on that route get `schema: undefined` as well, and a `.schema()` on it is ignored.

```ts
const upload = new Method({ path: '/upload', methods: ['post'] })
  .extend({ rawBody: true })
  .handler(async ({ request, response }) => {
    const body = request.getBodyStream() // live stream, nothing buffered
    // ...
  })
```

## 🔗 Related Packages

- [@asterflow/adapter](https://www.npmjs.com/package/@asterflow/adapter) - supplies the `Runtime` enum this package's types key off of, and calls this package's `create*Request` factories to build requests for each runtime
- [asterflow](https://www.npmjs.com/package/asterflow) - core framework, uses `Request` as the request type passed into handlers
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - imports `Request`/`AsterRequest` as the request type for route and middleware handlers
- [@asterflow/multipart](https://www.npmjs.com/package/@asterflow/multipart) - extends `AsterRequest` via `.extend()` to attach parsed multipart form data

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).

## `locals`, estado do corpo e limite

- `request.locals`: objeto por pedido, tipado por augmentation de `RequestLocals` (`declare module '@asterflow/request' { interface RequestLocals { session?: Session } }`). Substitui `WeakMap`s nos plugins.
- `getBody()` é memoizado (mesmo valor/`Promise`); `request.bodyState` é `'unread' | 'reading' | 'read' | 'streamed'`.
- `request.maxBodyBytes` (definido pelo adapter a partir de `AsterFlowOptions.maxBodyBytes`): `getBodyStream()` e `getBody()` (todos os adapters) lançam `BodyTooLargeError` (`BodyTooLargeError.is(err)`) acima do limite, inclusive chunked. No Bun, com limite, o corpo original é lido direto (sem `clone()`) e a fonte é cancelada ao passar do limite; `getBodyStream()` depois reentrega os bytes. Express/Fastify: ver `ParsedBody.framework` (corpo já parseado é checado por `Content-Length` e tamanho cru quando disponível). `NodeBody.timeoutMs` (30s) controla o timeout de leitura no Node.
- `AnyAsterRequest` = `AsterRequest<Runtime>`: o tipo do request nos hooks dos plugins.
- `Runtime` é reexportado (só tipo).

## Query e `signal`

`getPathname()` devolve o alvo **com** a query (`/users?page=2`) em todos os adapters. Para as partes, use:

- `getPath()`: `/users`
- `getSearch()`: `'?page=2'`, ou `''`
- `getQuery(nome)`: o primeiro valor decodificado, ou `undefined`
- `getQueryAll(nome)`: todos os valores

`request.signal` é um `AbortSignal` abortado quando o cliente desconecta antes do fim da resposta. No Bun é o `request.signal` nativo. Em Node, Express e Fastify ele vem do `'close'` do `ServerResponse`, que os adapters passam como terceiro argumento opcional de `create*Request`. É criado na primeira leitura. Sem suporte da base, é um sinal que nunca aborta. O sinal só tem sentido **antes do fim da resposta**: depois que ela termina, ele não aborta mais em Node/Express/Fastify, e no Bun o sinal nativo pode abortar depois do envio (ignore-o nesse ponto). Lido tarde, com a conexão já fechada ou o socket destruído, ele já nasce abortado. Em Node/Express/Fastify ele também aborta no `'close'` do pedido com o corpo incompleto (upload cortado), sem esperar o `'close'` da resposta.

## Headers repetidos e limite por chamada (rodada 3)

- `getHeaderAll(name)` devolve um valor por linha recebida no Node, no Express e no Fastify (`rawHeaders`). `getRawHeaders()` devolve os pares `[nome minúsculo, valor]`.
- No Bun e na Fetch, o `Headers` já juntou as linhas repetidas antes de o AsterFlow ver o pedido, e não há como recuperar o original. A Fetch padrão junta com `', '`, o que quebra `Cookie` (RFC 6265bis §4.2.1). Para `cookie`, `getHeaderAll` separa de novo com uma heurística (`HeaderMap.splitMergedCookie`: corta em `', '` seguido de `nome=`). O Bun 1.4 já junta `Cookie` com `'; '`.
  - Formas que a heurística não recupera: um valor que contém `', '` seguido de algo com cara de `nome=` (ex.: `a=x, b=y` vira dois cookies); e, quando o runtime já juntou com `'; '`, cada linha original vira uma só (`getHeaderAll('cookie')` devolve um valor com vários pares). Plugins que precisam dos pares exatos devem ler o valor juntado (`getHeaders().cookie`) e separar pelo separador da RFC 6265 (`'; '`), não depender de `getHeaderAll` no Bun/Fetch.
- `getRawHeaders()`/`getHeaderAll()` ficam em cache depois da primeira chamada. `getHeaders()` também fica em cache por padrão (`AsterRequest.cacheHeaders = true`); trocar a base do request descarta os caches. Para reler a base a cada chamada, use uma subclasse com `static cacheHeaders = false` registrada no `this.classes` do app. O objeto devolvido por `getHeaders()` é compartilhado entre as chamadas: trate-o como somente leitura e copie (`{ ...request.getHeaders() }`) antes de mudar.
- `getBody({ maxBytes })` usa um limite só desta chamada, sempre `min(maxBytes, maxBodyBytes)`. Um `Content-Length` acima dele rejeita sem ler. Toda rejeição causada por `maxBytes` tem `BodyTooLargeError.perCall === true` (o limite global dá `false`). Para corpo chunked (sem `Content-Length`), o comportamento depende do teto configurado:

  | Teto configurado no app | Leitura chunked com `maxBytes` | `getBody()` seguinte ou concorrente |
  | --- | --- | --- |
  | `maxBodyBytes` | lida uma vez com o limite global (memoizada); `getBodySize()` comparado depois; só esta chamada rejeita | resolve |
  | só `body.maxBufferBytes` | lida uma vez com teto `max(maxBytes, maxBufferBytes)`; `maxBytes` vira pós-checagem | resolve (estourar o teto é um 413 global memoizado) |
  | nenhum | lida com o próprio `maxBytes` como limite (memória limitada) | rejeita com `BodyConsumedError` (`consumed: true`, subclasse de `BodyTooLargeError`) |

  **Recomendação:** plugins que chamam `getBody({ maxBytes })` e depois deixam o corpo para outros (csrf, http-proxy) devem exigir ou recomendar `body.maxBufferBytes` (ou `maxBodyBytes`). Um teto padrão de 1 MiB para `maxBufferBytes` fica para a próxima major (mudaria comportamento).
- O limite vai explícito para a base (`RequestAbstract.getBody({ limit })`, opcional): `maxBodyBytes` nunca é alterado, então um `getBodyStream()` concorrente não herda o limite. Corpos que Express/Fastify já parsearam como objeto só têm o `Content-Length` conferido (sem `Content-Length`, não são conferidos contra `maxBytes`; fixado em teste). `BodyLimit.with(request, n, fn)` continua disponível, mas baixa o limite da leitura compartilhada (uma falha nela fica memoizada no adapter); prefira `getBody({ maxBytes })`.
- `BodyLimit.drainCap` (padrão `0`): bytes lidos e descartados depois de um estouro antes de cancelar a origem (`BodyLimit.drain`). Com valor > 0 o cliente termina o upload antes do 413.
- Fastify: com `request.raw`, o `Content-Length` declarado é conferido contra `maxBodyBytes` também para corpos que o Fastify já parseou (`ParsedBody.framework`), como no Express. Sem `request.raw` (request estrutural, montado à mão) o `Content-Length` declarado também é conferido contra `maxBodyBytes` (ou o `limit` da chamada) antes de devolver o corpo parseado. O `getBody({ maxBytes })` ainda confere o `Content-Length` e o tamanho de corpos `string`/`Buffer`.

## Drenagem por app (rodada 4)

Use as opções do app: `new AsterFlow({ body: { drainCap, drainTimeoutMs } })`. O adapter copia os valores para `request.drainCap`/`request.drainTimeoutMs` (por pedido), e `request.getDrainOptions()` os entrega a quem drena depois de um 413, em `getBody()` **e** `getBodyStream()`, nos 4 adapters: no Bun, `BodyLimit.drain` (`cap` = bytes descartados antes de cancelar); no Node/Express/Fastify, `IncomingBody.drain(message, cap, timeoutMs)` (`cap` = bytes descartados antes de pausar e destruir a mensagem, `timeoutMs` = prazo de destruição sem resposta ligada). `Request.drainCap`/`Request.drainTimeoutMs` (estáticos de uma subclasse registrada no app via `this.classes`) são o padrão da classe. Precedência, igual à de `trustProxy`: opção do app > static da classe > padrão de processo (`BodyLimit.drainCap`/`drainTimeoutMs` no Bun, `IncomingBody.drainLimit`/`drainGraceMs` no Node/Express/Fastify).

**Padrão diferente por runtime.** Sem `body.drainCap` no app (nem static na subclasse), o Bun cancela a origem na hora (`BodyLimit.drainCap = 0`) e o Node/Express/Fastify descartam até 64 KiB (`IncomingBody.drainLimit`) antes de destruir a mensagem. Os prazos são 1000 ms nos dois (`BodyLimit.drainTimeoutMs`, `IncomingBody.drainGraceMs`). Para o mesmo comportamento depois de um 413 em todos os adapters, defina `new AsterFlow({ body: { drainCap, drainTimeoutMs } })`.

**Statics são só padrões de processo.** `BodyLimit.drainCap`/`drainTimeoutMs` e `IncomingBody.drainLimit`/`drainGraceMs` valem para todo app do processo que não definiu a opção: mudar um deles afeta todos esses apps ao mesmo tempo. Não os altere para configurar um app; use `AsterFlowOptions.body` (ou um static numa subclasse de `Request` registrada via `this.classes`). Eles continuam graváveis só por compatibilidade.

`request.getOrigin({ trustProxy?, protocol? })`: o padrão de `trustProxy` vem de `new AsterFlow({ trustProxy })` (copiado para `request.trustProxy`) e depois do static `Request.trustProxy`; a opção da chamada sempre vence. O protocolo padrão é `protocol`, senão o do socket (`RequestAbstract.getProtocol()`: `socket.encrypted` no Node/Express/Fastify, a URL no Bun, então um servidor TLS direto dá `https://`), senão `http`. Com `trustProxy`, usa **ou** `Forwarded` (RFC 7239, primeiro elemento, quoted-strings respeitadas, chaves sem distinção de caixa) quando ele traz `proto`/`host`, **ou** o par `X-Forwarded-Proto`/`X-Forwarded-Host`, nunca uma mistura. O host passa por uma lista de permissão (`hostname`, IPv4, `[ipv6]`, `:porta` opcional); fora dela, `getOrigin()` devolve `undefined`.
