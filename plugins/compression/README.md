<div align="center">

# @asterflow/compression

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fcompression&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/compression?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Compresses outgoing responses with `br`, `gzip`, `deflate` or `zstd`, negotiated from `Accept-Encoding`. It works for buffered and streaming bodies, with no dependencies beyond `node:zlib`.

## 📦 Installation

```bash
bun add asterflow@next @asterflow/compression@next
```

Register the plugin on an AsterFlow app (in any order):

```ts
import { AsterFlow } from 'asterflow'
import { compressionPlugin } from '@asterflow/compression'

const app = new AsterFlow()
  // ...other plugins first
  .use(compressionPlugin, { threshold: 1024 })
```

### ✨ Features

- **Every response** - the plugin runs in `onSend`, so 404s, 422s, 500s and responses returned by other plugins are compressed too.
- **RFC 9110 negotiation** - q-values, `*`, `identity`, `q=0`, `x-gzip` and case-insensitive names are all handled. Equal q-values are broken by the server's preference order. When no coding is acceptable, the response is sent uncompressed (never a 406).
- **Correct caching headers**:
  - `Vary: Accept-Encoding` is merged into any existing `Vary` and is never duplicated.
  - A strong `ETag` is weakened to `W/"..."`.
  - `Content-Length` is rewritten for buffered bodies and dropped for streams.
- **Safe skips** - responses are left alone in these cases:
  - 1xx, 204, 205, 304, 206, 416 or any `Content-Range` (partial responses still get `Vary`; a 304 gets the `Vary` and weakened `ETag` its 200 would carry);
  - `HEAD` gets the same coding headers as GET, without a body or `Content-Length`;
  - a `Content-Encoding` is already set;
  - `Cache-Control: no-transform`;
  - an empty body or a body below the `threshold`;
  - a content type that is not compressible (images, video, archives, `text/event-stream`).
- **Streaming** - `ReadableStream`, async iterables, Node `Readable` and `Blob` bodies are piped through a zlib stream with backpressure.
- **zstd** - detected at runtime (`Compressor.supports('zstd')`) and opt-in through `encodings`.
- **Per-route control** - `.compression(false)` turns compression off for a route, and `.compression({...})` overrides the threshold, encodings or levels for it. Asking for `zstd` on a route when the runtime lacks it logs a warning once per route. When a coding is applied, `Accept-Ranges` is set to `none`, and streamed bodies are flushed after every chunk so progressive responses (ndjson, chunked HTML) reach the client immediately.

## ❓ How to Use

With `@asterflow/fs`, routes are written as `new Method().type(...)` with **no options**: the path comes from the file, so never declare `path`. The `path` option is only for routes registered manually with `app.controller(...)`.

With `@asterflow/fs` — `routes/download.ts`:

```ts
import { Method } from '@asterflow/router'

// Never compress this route
export default new Method().type(Method.GET)
  .compression(false)
  .handler(({ response }) => response.stream(Bun.file('big.zip')))
```

Without `@asterflow/fs` — declare the path and register the route manually:

```ts
import { AsterFlow } from 'asterflow'
import { Method } from '@asterflow/router'

const data = { rows: [] as string[] } // placeholder payload

// Compress everything, gzip only
const report = new Method({ path: '/report' }).type(Method.GET)
  .compression({ threshold: 0, encodings: ['gzip'] })
  .handler(({ response }) => response.success(data))

const app = new AsterFlow() // plus .use(compression(...))
app.controller(report)
```

### Options

| Option | Default | Description |
| --- | --- | --- |
| `encodings` | `['br', 'gzip', 'deflate']` | Server preference order. Add `'zstd'` to enable it. |
| `threshold` | `1024` | Minimum size in bytes. Streams of unknown length are always compressed. |
| `syncThreshold` | `16384` | Buffered bodies smaller than this are compressed with the `zlib.*Sync` calls on the event loop; larger ones go to the libuv threadpool (4 threads by default, shared with `fs`/`dns`). For a few KiB the hand-off and queueing cost more than the compression itself. Set `0` to always use the threadpool. |
| `filter` | `Compressor.compressible` | `(contentType, response) => boolean`. Replaces the default test; to extend it, call it yourself (see below). |
| `brotli.quality` | `4` | 0-11. |
| `gzip.level` / `deflate.level` | `6` | -1-9 (-1 is the zlib default, 6). |
| `zstd.level` | `3` | -131072-22. zstd needs a runtime whose `node:zlib` has it (Node 22.15+/23.8+, Bun); otherwise it is never offered and a warning is logged once at startup (global options) or on the route's first request (route options). |
| `compressStreams` | `true` | Set to `false` to leave streaming bodies untouched. |
| `weakenEtag` | `true` | Turns a strong ETag into a weak one. |

An option set to `undefined` keeps its default, so conditional configs such as `{ threshold: env.VALUE }` are safe. On a route, `undefined` keeps the app's value.

Options are validated on `listen()` and when `.compression({...})` is called on a route: an unknown option, an out-of-range level, a negative or non-finite `threshold`/`syncThreshold`, an unknown name in `encodings`, a non-function `filter` or a non-boolean `compressStreams`/`weakenEtag` throws a `TypeError` at startup.

Extending the default filter:

```ts
import { Compressor, compressionPlugin } from '@asterflow/compression'

app.use(compressionPlugin, {
  filter: (type) => Compressor.compressible(type) || type === 'application/x-custom'
})
```

### Classes

- `Compressor` - `new Compressor(options).apply(request, response, router?, logger?)`, `Compressor.supports(encoding)`, `Compressor.validate(options)`, `Compressor.negotiate(header, available)` ([`negotiator`](https://github.com/jshttp/negotiator)) and `Compressor.compressible(contentType)` ([`compressible`](https://github.com/jshttp/compressible), mime-db, plus NDJSON, GraphQL and CSV)

## 🔒 Security: BREACH / CRIME

Compressing a response that reflects attacker-controlled input next to a secret (a CSRF token, session data, an API key) leaks that secret through the compressed length ([BREACH](https://www.breachattack.com/), CVE-2013-3587). An attacker who can make the victim send requests and observe response sizes can recover the secret byte by byte.

- Turn compression off on such routes with `.compression(false)`.
- Or mask the secret per response (XOR it with a random value sent alongside), so it never repeats across responses.
- A response with `Cache-Control: no-transform` is never compressed either, which also works from inside a handler.

## ⚡ Performance and defaults

- **Opt-in.** The plugin is never registered for you: compressing costs CPU on every response, and when a reverse proxy or CDN (nginx, Caddy, Cloudflare) already compresses, doing it in the app only adds work. Enable it when the app talks to clients directly or the proxy does not compress.
- **Brotli quality 4 with a size hint.** Quality 11 is meant for static assets and is tens of times slower; 4 compresses better than gzip 6 at a similar cost. Each buffered body passes its size as `BROTLI_PARAM_SIZE_HINT`, so small bodies use smaller windows.
- **zstd stays opt-in.** It is fast and dense, but browser support is recent and only some runtimes ship it in `node:zlib` (Bun, Node 22.15+/23.8+). Add it to `encodings` when the runtime has it.
- **Cheap paths first.** The `threshold` check runs before `Accept-Encoding` is negotiated, negotiation results are memoized per header value, and zlib parameters are built once per options object.
- **Proxies.** Every eligible response carries `Vary: Accept-Encoding` so shared caches keep one entry per coding. Proxies that re-compress or decompress should be told not to, or the app's compression should be turned off.

## ⚠️ Ordering

Compression's `onSend` hook is registered with `{ order: 'last' }` (see `HookOptions` in `@asterflow/plugin`), so it runs after body-rewriting or `ETag`-setting `onSend` hooks whatever the `app.use()` order. Only another hook that also uses `order: 'last'` and is registered later (or a `final: true` hook) still runs after it.

## 🗂️ With @asterflow/static

Both plugins can be registered in either order (`onSend` also runs on static's `onRequest` short-circuit). Covered end to end by [`test/logic/plugins/compression/static.test.ts`](../../test/logic/plugins/compression/static.test.ts).

- **Precompressed variants** (`precompressed: true`, `.br`/`.gz`): the response already carries `Content-Encoding`, so it is sent byte-for-byte with its `Content-Length`, `Accept-Ranges` and `ETag` untouched.
- **Partial responses** (206, 416, or any `Content-Range`): never re-encoded. They still get `Vary: Accept-Encoding` when the full response would (RFC 9110 §15.3.7).
- **Bodiless responses** (1xx, 204, 205): never touched. A 304 keeps its body and `Content-Encoding`, but gets the `Vary` (and weakened `ETag`, unless the client revalidated a strong tag) its 200 would carry (RFC 9110 §15.4.5).
- **HEAD**: an empty body with a declared `Content-Length` is treated as that size, so HEAD gets the same `Content-Encoding`/`Vary`/`ETag`/`Accept-Ranges` as GET (without `Content-Length`).
- **On-the-fly encoding** weakens the `ETag` (`W/"..."`) and sets `Accept-Ranges: none`. With static's `etag: 'strong'`, an `If-Range` carrying the weakened tag gets a full 200, never a range of the encoded body; `If-None-Match` compares weakly, so it still gets a 304.

## 📄 License

MIT
