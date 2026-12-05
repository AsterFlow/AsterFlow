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
bun add asterflow@next @asterflow/router@next @asterflow/openapi@next zod
```

`asterflow` is a peer dependency. The schema libraries are not: the plugin reads the schemas your routes already use.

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

- **Zero-config document** - every route in `app.routes.list()` becomes an operation: path, methods, path/query parameters from the route template and the request body from the route `schema`.
- **Automatic security** - `.jwt()` and `.auth()` routes get a `security` requirement (`bearerAuth`, registered in `components.securitySchemes` when you did not declare it; `.auth({ strategies })` uses the strategies declared as schemes) and `.csrf()` routes document the token header on POST/PUT/PATCH/DELETE. `autoSecurity: false` turns it off.
- **Optional route metadata** - `.openapi({...})` is never required: it only enriches a route with summary, description, tags, operationId, responses, security, extra parameters, or hides the route.
- **Schema conversion** - zod schemas become JSON Schema by the maintained converters: zod 4 through its own Standard JSON Schema (`z.toJSONSchema`, input side), zod 3 through [`zod-to-json-schema`](https://github.com/StefanTerdell/zod-to-json-schema). Recursive schemas (`z.lazy`, zod 4 getters) become `$ref`s to `components.schemas`, and defaults without a JSON form (bigint, Date) are converted. `zod` (3.25+ or 4) is a peer dependency. TypeBox (`typebox` 1.x) schemas already are JSON Schema and pass through without their `~` keys; a property with a default is not required. Anything else goes through your `convertSchema` hook.
- **Path templates** - `:id`, `[id]`, typed params (`.number`, `.boolean`, `.array`, `.enum[a,b]`), catch-all, `*`, query templates (`?page.number=1&~q`), and the optional catch-all `[[...x]]`, documented as two paths. Every documented path is one the router answers: `:~x` only makes the type optional, its segment stays required in the URL and in the document.
- **Lazy and cached** - the document is built on first use, cached, and rebuilt when routes are added; `app.openapi.invalidate()` forces a rebuild.
- **Docs UI** - a Scalar page loaded from a pinned jsDelivr URL with Subresource Integrity, HTML/JSON escaping, a `Content-Security-Policy` header (script hash + optional per-request `nonce`).
- **Hardened endpoints** - `X-Content-Type-Options: nosniff`, `Cache-Control: no-cache` + `ETag` (answers `304` to `If-None-Match`), `Referrer-Policy: no-referrer` on the page; `HEAD` returns the same headers with an empty body. Every header is configurable.
- **Access control** - `enabled` turns the endpoints off (e.g. in production) and `authorize` gates them per request.
- **No real routes** - `/openapi.json` and `/docs` are answered in `onRequest`, so they never show up in `app.routes.list()`.

## ❓ How to Use

Install the plugin once on the app and write routes as usual: **every registered route is documented**, no per-route call needed. With `@asterflow/fs` the path comes from the file (`routes/pets/[id].ts` → `/pets/{id}`):

```ts
// routes/pets/[id].ts
import { Method } from '@asterflow/router'
import '@asterflow/jwt'
import { z } from 'zod'

const Pet = z.object({ id: z.number().int(), name: z.string() })

// Documented as PUT /pets/{id}: path param `id`, JSON body from the schema,
// `security: [{ bearerAuth: [] }]` from `.jwt()` and a 422 validation response.
export default new Method()
  .type(Method.PUT)
  .jwt()
  .schema(Pet.omit({ id: true }))
  .handler(({ response, schema }) => response.success(schema))
```

To enrich a route (summary, description, tags, responses, operationId, security override, or `hide: true` to drop it), add the optional `.openapi(meta)` - it only adds metadata, the handler types do not change:

```ts
export default new Method()
  .type(Method.PUT)
  .schema(Pet.omit({ id: true }))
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
| `autoSecurity` | `true` | Infers `security` from `.jwt()`/`.auth()` (and `optional` adds `{}`) and the CSRF header from `.csrf()`. A route's `.openapi({ security })` always wins. |
| `convertSchema` | - | `(schema) => JsonSchema \| undefined`, tried before the built-in conversion: use it for a schema you want written differently. |

### Programmatic access

The service is created by `app.use(openapiPlugin)`; the document is built lazily on the first access (first request or first call below), cached, and rebuilt when the number of routes changes. Replacing or editing a route without changing the count (e.g. mutating its OpenAPI metadata) needs `app.openapi.invalidate()`. A build that throws is not retried on every request: the error is kept until routes change or `invalidate()` is called.

```ts
app.openapi.document()              // OpenAPIObject (a copy: mutating it does not change what is served)
app.openapi.toJSON()                // cached JSON string, as served at jsonPath
app.openapi.invalidate()            // rebuild on next access
app.openapi.html(nonce?)            // docs HTML; throws if the page is disabled
app.openapi.cspHash()               // "'sha256-...'" of the inline script, for a hash-based CSP
app.openapi.contentSecurityPolicy() // the CSP sent with the page
```

### Notes

- **Plugin order** - the endpoints are served from `onRequest`. Plugins registered *before* `openapiPlugin` (auth, rate limit...) run first and can protect `/docs`; plugins registered after it cannot (use `authorize`). If you register a real route on `jsonPath`/`docsPath`, the plugin answers `GET`/`HEAD` first, so those operations are left out of the document with a warning (other methods stay).
- **CSP nonce** - pass a function (`docs: { nonce: () => crypto.randomBytes(16).toString('base64') }`): a new nonce per response, in the HTML and in the CSP header; such pages are sent with `Cache-Control: no-store` and no `ETag`. Nonces must match the CSP `base64-value` grammar (`A-Z a-z 0-9 + / _ -`, optional `=` padding): an invalid value from the function is dropped with a warning, and `html(nonce)`/`contentSecurityPolicy(nonce)` throw a `TypeError`. A fixed string works but is logged as a warning, since it becomes public on the first page load. Without a nonce the CSP uses the inline script hash.
- **CSP script source** - `script-src` lists the exact script URL (e.g. `https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.76.4/dist/browser/standalone.js`), never the whole CDN origin, plus the SRI hash when `integrity` is set; a relative `cdn` uses `'self'`.
- **Custom `cdn`** - set `docs.integrity` too, otherwise the script loads without SRI (a warning is logged).
- **Plugin context** - the options are not in the `plugins` argument of the handlers. Use `app.openapi`, or `app.plugin(openapiPlugin)` for the options.
- **`all` routes** are listed under the seven HTTP verbs, without replacing verbs that another route declared explicitly.
- **Bodies on GET/HEAD/DELETE** are documented when the route declares the method explicitly and has a `schema` (the core validates the body for every method); GET/HEAD bodies also log a warning, since Fetch clients cannot send them. Verbs that come from `all` get no body on GET/HEAD.
- **Defaults** are written as JSON: `bigint` becomes a number (or a string when unsafe), `Date` an ISO string, `Map`/`Set` arrays; functions, symbols, class instances and cycles drop `default` with a warning. A `default`, `z.lazy` getter or `convertSchema` hook that throws is documented as `{}`/without `default`, with a warning.
- **Schemas that throw** on `undefined` (`z.preprocess`, async refinements) are inspected structurally to decide whether a field is required.
- **Same path, different names** (`/u/:id` and `/u/[name]`) are the same path for OpenAPI: they are merged under the first one, with a warning.
- **Multipart routes** (`.multipart({...})` from `@asterflow/multipart`) are documented as `multipart/form-data`, with file fields as `contentMediaType: application/octet-stream`.
- Warnings (unsupported schemas, regex flags, empty enums, unknown security schemes, invalid response keys, duplicated operations and operationIds, path collisions) go to the plugin logger, `asterflow:openapi`.

## 🔗 Related Packages

- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()`
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.openapi(...)` to `Method` via declaration merging
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - `HttpErrorBody` (the documented error shape and the `403` sent by `authorize`); status descriptions come from Node's `http.STATUS_CODES`

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
