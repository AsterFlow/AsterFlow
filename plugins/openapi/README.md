<div align="center">

# @asterflow/openapi

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fopenapi&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/openapi?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Generates an OpenAPI 3.1 document from your AsterFlow routes and schemas, and serves it as JSON plus an interactive docs UI.

## 📦 Installation

```bash
bun install @asterflow/openapi
```

Register the plugin on an AsterFlow app:

```ts
import { AsterFlow } from 'asterflow'
import { openapiPlugin } from '@asterflow/openapi'

const app = new AsterFlow()
  .use(openapiPlugin, {
    info: { title: 'Pets', version: '2.0.0' },
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    security: [{ bearer: [] }]
  })

await app.listen({ port: 3000 })
// GET /openapi.json -> OpenAPI 3.1.1 document
// GET /docs         -> Scalar API Reference
```

### ✨ Features

- **Zero-config document** - every route in `app.routes()` becomes an operation: path, methods, path/query parameters from the route template and the request body from the route `schema`.
- **Route metadata** - `.openapi({...})` on `Method` adds summary, description, tags, operationId, responses, security, extra parameters, or hides the route.
- **Schema conversion** - zod v3 schemas become JSON Schema 2020-12 (objects, strings with formats/limits/patterns, numbers, enums, native enums, literals, arrays, tuples, unions, discriminated unions, intersections, records, maps, sets, optional/nullable/default, effects/pipe, recursive `z.lazy` via `$ref`). `@caeljs/tsh` shapes are converted best-effort. Anything else (including zod v4) goes through your `convertSchema` hook.
- **Path templates** - `:id`, `[id]`, typed params (`.number`, `.boolean`, `.array`, `.enum[a,b]`), optional segments (`:~x`, `[[...x]]`, expanded into one path per variant), catch-all, `*` and query templates (`?page.number=1&~q`).
- **Lazy and cached** - the document is built on first use, cached, and rebuilt when routes are added; `app.openapi.invalidate()` forces a rebuild.
- **Docs UI** - a Scalar page loaded from a pinned jsDelivr URL with Subresource Integrity, HTML/JSON escaping, a `Content-Security-Policy` header (script hash + optional per-request `nonce`).
- **Hardened endpoints** - `X-Content-Type-Options: nosniff`, `Cache-Control: no-cache` + `ETag` (answers `304` to `If-None-Match`), `Referrer-Policy: no-referrer` on the page; `HEAD` returns the same headers with an empty body. Every header is configurable.
- **Access control** - `enabled` turns the endpoints off (e.g. in production) and `authorize` gates them per request.
- **No real routes** - `/openapi.json` and `/docs` are answered in `onRequest`, so they never show up in `app.routes()`.

## ❓ How to Use

Describe a route with `.openapi(meta)` - it only adds metadata, the handler types do not change:

```ts
import { Method } from '@asterflow/router'
import { z } from 'zod'

const Pet = z.object({ id: z.number().int(), name: z.string() })

export default new Method({ path: '/pets/:id.number', methods: ['put'], schema: Pet.omit({ id: true }) })
  .openapi({
    summary: 'Update a pet',
    tags: ['pets'],
    query: z.object({ notify: z.boolean().optional() }),
    responses: {
      200: Pet,
      404: { description: 'Pet not found' }
    }
  })
  .handler(({ response, schema }) => response.success(schema))
```

Every route with a `schema` also gets a `422` response: the shared `ErrorBody` component (`{ error, code, message, details? }`) with `details.issues`, exactly what the core sends when validation fails. Turn it off with `errorResponses: false`. Default response descriptions are the HTTP reason phrases (`Not Found`, `Unprocessable Entity`...).

### Configuration

| Option | Default | Description |
| :--- | :--- | :--- |
| `info` | `{ title: 'AsterFlow API', version: '1.0.0' }` | Merged with the defaults, so `{ title }` alone is fine. |
| `servers`, `tags`, `externalDocs` | - | Copied to the document. Route tags not declared here are appended. |
| `securitySchemes`, `security` | - | Components and global security. A route's `security` overrides it; `[]` makes the route public. |
| `middlewareSecurity` | `{}` | `middleware.name -> security`, e.g. `{ auth: [{ bearer: [] }] }`, applied to routes that `use` that middleware. |
| `enabled` | `true` | `false` stops serving both endpoints; `app.openapi.document()` still works. Consider `process.env.NODE_ENV !== 'production'`. |
| `authorize` | - | `(request, response) => boolean \| AsterResponse` (sync or async), checked before serving. `false` answers `403` (`OPENAPI_FORBIDDEN`), a response is sent as is. |
| `headers` | - | Extra headers for both endpoints; `false` removes a default (`{ 'Cache-Control': 'max-age=60' }`). |
| `jsonPath` | `'/openapi.json'` | `false` disables the JSON endpoint. |
| `docsPath` | `'/docs'` | `false` disables the UI. Must differ from `jsonPath`. |
| `docs` | - | Scalar page: `title`, `cdn`, `integrity` (SRI; defaults to the hash of the pinned `cdn`, `false` omits it), `specUrl`, `nonce`, `configuration` (passed to `Scalar.createApiReference`) and `headers` (page only, e.g. `{ 'Content-Security-Policy': false }`). |
| `errorResponses` | `true` | Adds the `422` response and the `ErrorBody` component. |
| `exclude` | `[]` | Strings match `entry.path` exactly; RegExps are tested against it (`g`/`y` flags are dropped, so results are stable). |
| `convertSchema` | - | `(schema) => JsonSchema \| undefined`, tried before the built-in converters (e.g. zod v4 with `z.toJSONSchema`). |

### Programmatic access

The service is created by `app.use(openapiPlugin)`; the document is built lazily on the first access (first request or first call below), cached, and rebuilt when the number of routes changes. Replacing or editing a route without changing the count (e.g. mutating its `extensions.openapi`) needs `app.openapi.invalidate()`. A build that throws is not retried on every request: the error is kept until routes change or `invalidate()` is called.

```ts
app.openapi.document()              // OpenAPIObject (a copy: mutating it does not change what is served)
app.openapi.toJSON()                // cached JSON string, as served at jsonPath
app.openapi.invalidate()            // rebuild on next access
app.openapi.html(nonce?)            // docs HTML; throws if the page is disabled
app.openapi.cspHash()               // "'sha256-...'" of the inline script, for a hash-based CSP
app.openapi.contentSecurityPolicy() // the CSP sent with the page
```

The building blocks are public classes too: `OpenApiBuilder`, `SchemaConverter`, `RoutePath`, `ScalarPage` and `OpenApiOptions`.

### Notes

- **Plugin order** - the endpoints are served from `onRequest`. Plugins registered *before* `openapiPlugin` (auth, rate limit...) run first and can protect `/docs`; plugins registered after it cannot (use `authorize`). If you register a real route on `jsonPath`/`docsPath`, the plugin answers `GET`/`HEAD` first, so those operations are left out of the document with a warning (other methods stay).
- **CSP nonce** - pass a function (`docs: { nonce: () => crypto.randomBytes(16).toString('base64') }`): a new nonce per response, in the HTML and in the CSP header; such pages are sent with `Cache-Control: no-store` and no `ETag`. Nonces must match the CSP `base64-value` grammar (`A-Z a-z 0-9 + / _ -`, optional `=` padding): an invalid value from the function is dropped with a warning, and `html(nonce)`/`contentSecurityPolicy(nonce)` throw a `TypeError`. A fixed string works but is logged as a warning, since it becomes public on the first page load. Without a nonce the CSP uses the inline script hash.
- **CSP script source** - `script-src` lists the exact script URL (e.g. `https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.76.4/dist/browser/standalone.js`), never the whole CDN origin, plus the SRI hash when `integrity` is set; a relative `cdn` uses `'self'`.
- **Custom `cdn`** - set `docs.integrity` too, otherwise the script loads without SRI (a warning is logged).
- **Shared plugin context** - the core merges every plugin's config into the `plugins` object handlers receive. Only the keys you pass are merged (defaults are not), but generic keys such as `info`, `security`, `tags`, `servers`, `exclude` or `headers` can collide with other plugins' keys there; the last registered plugin wins in that view. The plugin itself always reads its own config.
- **`all` routes** are listed under the seven HTTP verbs, without replacing verbs that another route declared explicitly.
- **Bodies on GET/HEAD/DELETE** are documented when the route declares the method explicitly and has a `schema` (the core validates the body for every method); GET/HEAD bodies also log a warning, since Fetch clients cannot send them. Verbs that come from `all` get no body on GET/HEAD.
- **Repeated parameter names** (`/a/:id/b/:id`) are renamed `id`, `id2` so each template expression is unique; invalid typed query defaults (`?page.number=abc`) are omitted. Both log a warning.
- **Defaults** are written as JSON: `bigint` becomes a number (or a string when unsafe), `Date` an ISO string, `Map`/`Set` arrays; functions, symbols, class instances and cycles drop `default` with a warning. A `default`, `z.lazy` getter or `convertSchema` hook that throws is documented as `{}`/without `default`, with a warning.
- **Schemas that throw** on `undefined` (`z.preprocess`, async refinements) are inspected structurally to decide whether a field is required.
- **Same path, different names** (`/u/:id` and `/u/[name]`) are the same path for OpenAPI: they are merged under the first one, with a warning.
- **Multipart routes** (`.multipart({...})` from `@asterflow/multipart`) are documented as `multipart/form-data`, with file fields as `contentMediaType: application/octet-stream`.
- Warnings (unsupported schemas, regex flags, empty enums, unknown security schemes, invalid response keys, duplicated operations and operationIds, path collisions) go to the plugin logger, `asterflow:openapi`.

## 🔗 Related Packages

- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()`
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.openapi(...)` to `Method` via declaration merging
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - reads the request path and method to serve the endpoints
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - `errorBody`/`ErrorBody` (the documented error shape and the `403` sent by `authorize`); status descriptions come from Node's `http.STATUS_CODES`

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
