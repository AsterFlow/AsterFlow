<div align="center">

# @asterflow/http-proxy

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fhttp-proxy&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/http-proxy?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Reverse-proxies routes to upstream servers. Bodies stream in both directions, headers are rewritten, and timeouts are enforced. It is built on `fetch` and has no dependencies.

## 📦 Installation

```bash
bun install @asterflow/http-proxy
```

Register the plugin on an AsterFlow app:

```ts
import { AsterFlow } from 'asterflow'
import { httpProxyPlugin } from '@asterflow/http-proxy'

const app = new AsterFlow()
  .use(httpProxyPlugin, {
    routes: {
      '/api': 'http://127.0.0.1:4000',
      '/legacy': { target: 'http://legacy.internal/v1', changeOrigin: true, timeout: 5_000 }
    }
  })
```

### ✨ Features

- **Prefix map**: `routes` maps a prefix to a target. The longest prefix wins, and a prefix only matches on a segment boundary, so `/api` matches `/api` and `/api/x` but not `/apix`. A prefix needs no registered route. By default the prefix is stripped (`stripPrefix`).
- **Per-route targets**: `.proxy(target)` on a `Method` forwards that route. Its handler never runs. A route with `.proxy()` takes precedence over a matching prefix in `routes`. The path is forwarded as is (no prefix is stripped).
- **Built once**: every target is merged with `defaults` and compiled (rewrite regexes, the parsed URL) once per app; `.proxy()` targets once per route.
- **Path normalization**: `.`/`..` segments (also `%2e%2e`) are resolved before prefix matching, so `/api/../internal` is matched as `/internal` and never leaves the `/api` scope. A rewritten path that still contains a dot segment is a 403.
- **Streaming**: the request body (`request.getBodyStream()`) and the upstream body are piped with backpressure and are never buffered. If another plugin already consumed the raw body, the parsed `getBody()` is sent instead: strings, bytes, `Blob`, `FormData` and `URLSearchParams` as they are (for the last two `fetch` sets a fresh `Content-Type`), plain objects as JSON only when the `Content-Type` is JSON or missing. Anything else answers 500 `PROXY_BODY_CONSUMED` instead of sending a body that does not match its `Content-Type`.
- **Header hygiene**: hop-by-hop headers are removed in both directions (RFC 9110 §7.6.1). That covers `Connection` and every header it lists, plus `Keep-Alive`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade` and `Proxy-*`.
- **Forwarding headers**: `X-Forwarded-For` is set to `request.getIp()`, and `X-Forwarded-Proto/Host` are set (`xForwarded`, on by default). Incoming `X-Forwarded-*` and `Forwarded` headers are dropped unless `trustForwarded: true`, in which case they are appended to. The RFC 7239 `Forwarded` header is optional (`forwarded`), and so is `Via` (`via`).
- **Host policy**: the client's `Host` is kept by default. `changeOrigin: true` sends the target's host instead.
- **Redirects**: 3xx responses are passed through, not followed. A `Location` or `Content-Location` that points at the target, either absolute (`http://upstream/base/x`) or an absolute path (`/base/x`), is mapped from the target's base path to the stripped prefix (`rewriteLocation`). Absolute values get the client-visible origin; absolute paths stay relative.
- **Hooks**: `rewriteRequestHeaders` and `rewriteResponseHeaders` can mutate the headers or return a new `Headers`. If a hook throws, the client gets a 502. The proxy re-sanitizes whatever a hook returns: hop-by-hop headers (`Connection` and the headers it lists, `Keep-Alive`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade`, `Proxy-*`) and framing headers (`Content-Length`, plus `Expect` on requests) are always controlled by the proxy and the core. Forwarding headers (`X-Forwarded-*`, `Forwarded`) and `Host` set by a request hook are kept on purpose.
- **Timeouts and aborts**: `timeout` (time to upstream headers, default 30s) answers 504. `proxyTimeout` (total time, including the body) answers 504 before the headers and cuts the stream after them. When the client disconnects, the upstream request is aborted; that is logged at debug level, not as an error.
- **Standardized errors**: `{ error, code, message }` with `PROXY_BAD_GATEWAY` (502), `PROXY_GATEWAY_TIMEOUT` (504) or `PROXY_FORBIDDEN_TARGET` (403).

## ❓ How to Use

Forward one route, with its own options:

```ts
import { Method } from '@asterflow/router'
import '@asterflow/http-proxy'

export default new Method({ path: '/billing', methods: ['get', 'post'] })
  .proxy({
    target: 'http://billing.internal/api',
    rewrite: { '^/billing': '/v2' },           // regex -> replacement, first match wins
    rewriteRequestHeaders: (headers) => { headers.set('x-service-key', process.env.KEY!) },
    rewriteResponseHeaders: (headers) => { headers.delete('server') }
  })
  .handler(({ response }) => response.success({})) // never runs
```

The handler is required only because the `Method` builder registers a route through `.handler()`. The proxy answers in `onRequest`, so the handler is never called.

Because proxied requests are answered in `onRequest` (a short-circuit), the `onResponse` hooks of other plugins do not run for them. Plugins that must see proxied traffic should use `onRequest` (or `onSend`).

`defaults` applies options to every target:

```ts
app.use(httpProxyPlugin, {
  defaults: { forwarded: true, xForwarded: false, proxyTimeout: 60_000 },
  routes: { '/files': 'http://storage.internal' }
})
```

A failing upstream answers with the standard error body:

```json
{
  "error": "HTTP_502",
  "code": "PROXY_BAD_GATEWAY",
  "message": "Upstream request failed",
  "details": { "reason": "ECONNREFUSED" }
}
```

### 🔐 Security (SSRF)

- Targets come from your code or config, never from request data. The request path is assigned to the target URL's `pathname`, so `//evil.com/x` or an absolute URL in the request cannot change the upstream host. A path that escapes the target's base path (`..`) gets a 403.
- A `target` function, such as one that picks a host per tenant, is evaluated on every request and **fails closed**: it needs `allowedHosts`, otherwise every request gets a 403 `PROXY_FORBIDDEN_TARGET`. Opt out only with an explicit `allowAnyHost: true` and never with a function that reads request data. Entries are compared after normalizing with `URL` (case and default port do not matter): `host` allows any port, `host:port` only that port. Only `http:` and `https:` targets are accepted.
- `..`/`%2e%2e` segments are resolved before prefix matching, so a request cannot leave its prefix scope.
- Incoming `X-Forwarded-*` and `Forwarded` headers are removed by default (RFC 7239 §8.1), so a client cannot spoof its IP to the upstream. Set `trustForwarded: true` only when this app sits behind a proxy you control.

### ⚠️ Limitations

- Requests go out with `Accept-Encoding: identity`, because `fetch` (undici) always decompresses and the core has no raw-body passthrough. Compress at the edge with `@asterflow/compression`.
- `TE` is always removed, including `TE: trailers`, because `fetch` cannot relay response trailers. gRPC upstreams are not supported.
- Every upstream `Set-Cookie` line is relayed unchanged and in order (`response.appendCookie()`), including same-name cookies with different `Path`s and lines without `=`. Other repeated headers are joined with `, `.
- A streamed request body keeps the client's `Content-Length` when it is a single valid integer; otherwise (chunked uploads, or a body re-encoded after another plugin consumed it) `fetch` frames it itself.
- An empty query (`/api/x?`) reaches the upstream as `/api/x`: `URL` drops a lone `?`.
- When the upstream sends no `Content-Type`, the response defaults to `application/octet-stream`, which is core behavior.
- Bun's `fetch` collapses `//` in paths.
- WebSocket and `Upgrade` (101) are not supported: `Upgrade` is a hop-by-hop header that is stripped, and `fetch` cannot tunnel a connection.
- Client disconnects come from the core's `request.signal`. The aborted request is answered with the non-standard status `499` (the nginx convention). Nobody receives it, but it can show up in server-side access logs and metrics. This is intentional: the abort is logged only at `debug` (never `warn`/`error`), and no error body is written.
- Configuration is validated at `listen()`: an invalid fixed target, a non-http(s) protocol, an invalid `rewrite` regex or a bad `.proxy()` target on a registered route makes `listen()` reject. Only `target` functions are checked per request (502/403).

## 🔗 Related Packages

- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin): built as a plugin with `Plugin.create()`, working in `onRequest` before the 404 check
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router): adds `.proxy(...)` to `Method` via declaration merging
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request): uses `getBodyStream()` and `getIp()`
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response): streams the upstream body with `response.stream()`

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
