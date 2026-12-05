# Changelog

All AsterFlow packages share one version. The rules are in [VERSIONING.md](VERSIONING.md), and the code for every breaking change is in the [migration guide](docs/migration/2.x-to-3.0.md).

## Unreleased

### Added

- Routes, cookies and WebSocket messages accept any [Standard Schema](https://standardschema.dev): zod 3.24+, zod 4, valibot, arktype and others.
- TypeBox (`typebox` 1.x) schemas in `.schema()`, `.query()`, `.params()`, cookies, WebSocket messages and `@asterflow/openapi`, typed with `StaticDecode`. They are detected on their own, with no extra import; `typebox` is an optional peer, loaded on the first TypeBox schema. A codec that throws reports the path of its field.

### Breaking

- The 2.x forms no longer throw an error with the replacement: they were removed. `app.method()`, `app.router()`, `Method.create()`, `Router.create()` and `Router.builder()` do not exist, `new Method('post', { ... })` and the `methods` option are not checked at runtime, and assigning `request.maxBodyBytes`, `bodyTimeoutMs`, `drainCap`, `drainTimeoutMs` or `trustProxy` is ignored. Use the forms in the [migration guide](docs/migration/2.x-to-3.0.md).
- kfg support was removed: routes, cookies, WebSocket messages and `@asterflow/openapi` throw a `TypeError` for a `c` schema of kfg when the route is declared. Use TypeBox, which kfg is built on, or zod or another Standard Schema. `kfg` is no longer a peer dependency of `asterflow`.
- `typebox` is an optional peer dependency of the router, `zod` and `typebox` of `asterflow`, `vendor(schema)` returns the vendor of the schema (`'zod'`, `'valibot'`...) and `SchemaKind` was removed. Async schemas throw when they validate.
- `@asterflow/router` and `asterflow` need Node 20.19+ or 22.12+ (`engines.node` is `^20.19.0 || >=22.12.0`): TypeBox is loaded with `require()` of an ES module.
- `MiddlewareRunner.run(route, args)` is `Middleware.run(route, args)`. `RouteInspector.isMethod(value)` was removed: use `value instanceof MethodClass`, which also recognizes the routes of another copy of the package.
- `RouteInspector` and `SchemaValidator` are plain functions of `@asterflow/router`: `inspect(route)`, `extend(route, data)`, `augment(name, method)` (was `addMethod`), `mount(route, path)`, `validate(schema, value)` and `vendor(schema)` (was `kind`).
- The app picks the runtime by itself: `Bun.serve` under Bun, `node:http` under Node.js. The `driver` option, `adapters.node`, `adapters.bun` and the package `@asterflow/adapter` were removed; the runtime code is part of `asterflow`. Run `bun remove @asterflow/adapter`.
- `app.driver` is `app.adapter`. `app.runtime` says which runtime serves the app and `app.server` is the native server after `listen()`; `app.is(Runtime.Bun)` narrows both. `@types/bun` is a dependency of `@asterflow/core`, so `app.server` is always the real `Bun.Server` type.
- `listen()` without `port` uses `3000` on Node.js too (it picked a free port).
- `listen()` takes `{ port, hostname }` on both runtimes and returns a promise: the callback, `host` and the other options of `Bun.serve` were removed.
- `createBunRequest` and `createNodeRequest` were removed from `@asterflow/request`.
- The Bun websocket handler of `adapter.upgrades` is set with `set(handler)`, cleared with `set(undefined)` and read with `socket`, before `listen()`: calling `set()` while the server runs throws, the server is no longer reloaded. `setBunWebSocket`, `replaceBunWebSocket`, `clearBunWebSocket` and `bunWebSocket` were removed.
- `AsterFlowOptions` and `ServerHandle` have no type parameter, and the definition of `AsterFlow<{ ... }>` has no `drive`.
- `checkBodySetting` is no longer exported by `@asterflow/request`: it was only for the runtime code of `asterflow`.
- `@asterflow/cli`: `init --adapter <id>` is `init --runtime <id>`. The old flag is refused.
- `@asterflow/cors`: `CorsPolicy.actualHeaders()`, `preflightHeaders()` and `resolve()` were removed; `headers()` covers both and is synchronous unless the origin matcher is async. The `matcherTimeoutMs` option was removed (an async `origin` function is awaited as is), matcher failures are no longer throttled in the log, only unanchored `RegExp` origins warn, unknown options no longer suggest names from other CORS libraries, and an `Origin` is valid only when `URL` serializes it back to the same string (an uppercase host or a default port is denied). See the [migration guide](docs/migration/2.x-to-3.0.md#cors).
- `@asterflow/jwt` runs on [`jose`](https://github.com/panva/jose) instead of its own JWS code. `JWTKey`, `JWKSet`, `LocalJWKSet`, `RemoteJWKSet`, the `keys` option, `verify.cache` and `jwt.clearCache()` were removed. `jwks` takes a URL, a `{ keys }` set or a `jose` key resolver, and `jwksOptions` are `jose`'s `RemoteJWKSetOptions`. A secret is only `string | Uint8Array`, and `privateKey`/`publicKey` are a PEM, a JWK or a `CryptoKey`. The internal error codes fold into `jose`'s errors: every rejection other than expiry is `TOKEN_INVALID` with the `jose` error as `cause`, `maxAge` failures are `TOKEN_EXPIRED`, key errors are `KEY_INVALID`, and `JWTError.PUBLIC` was removed (use `error.publicCode`). `JWTAlgorithmName` is the list of names in `jose`'s `JWSAlgorithm` and `JWT.ALGORITHMS` was removed; with a `jwks`, `jwt.algorithms()` returns `undefined` and `jose` matches the algorithm to each key. A key that does not fit its use (a private key in `publicKey`) fails when it verifies, with `KEY_INVALID`. `JWTErrorCodes`, `JWTError.RETRY_AFTER`, `JWTError.isDelaySeconds` and `jwtError.applyHeaders()` were removed: codes are string literals (`JWTErrorCode`), and `toResponse()` writes the headers and the body. `sign()` lets `jose` set `iat`, `exp` and `nbf`: string durations follow `jose`'s format (`'1 hour'`, `'7 days'`, `'1y'` now work) and `sign.currentDate` was removed. See the [migration guide](docs/migration/2.x-to-3.0.md#jwt).
- `@asterflow/cookie` parses and formats cookies with [`cookie`](https://github.com/jshttp/cookie). Quotes around a value are kept (`a="b"` reads `"b"`), a pair with an empty name is kept, and values are encoded with fewer escapes (`user:1` instead of `user%3A1`). `CookieParser` and `CookieSerializer` were removed: call `parseCookie`/`stringifySetCookie` from `cookie`. The RFC 6265bis checks (prefixes, `Secure` for `SameSite=None`/`Partitioned`, the 4096-byte and 400-day limits) are left to the browser, `CookieOptions` is `cookie`'s own option type (lowercase `sameSite`/`priority` only), and the `INVALID_VALUE`, `INVALID_OPTION`, `PREFIX_VIOLATION` and `TOO_LARGE` codes are gone: `cookie` throws a `TypeError`.
- `@asterflow/cookie` signs with [`cookie-signature`](https://github.com/tj/node-cookie-signature): the MAC is base64 instead of base64url, so cookies signed by beta.2 no longer verify. The expiry signed into the value is gone: `CookieSigner#sign` takes no options, `UnsignResult.expiresAt` and `CookieSignOptions` were removed, `resignCookie` takes `maxAge`/`expires` again and the signer no longer memoizes results.
- `@asterflow/static` reads `Range` with [`range-parser`](https://github.com/jshttp/range-parser) and the conditional headers with [`fresh`](https://github.com/jshttp/fresh). A request with `Cache-Control: no-cache` never gets a 304, and `bytes=-N` on an empty file answers 200 instead of 416.
- `@asterflow/static` also builds ETags with [`etag`](https://github.com/jshttp/etag) (`W/"<size>~<mtime>"` in base36; a strong ETag no longer includes the inode), content types with [`mime-types`](https://github.com/jshttp/mime-types), picks precompressed variants with [`negotiator`](https://github.com/jshttp/negotiator) and caches lookups and bodies in `lru-cache`. Existing ETags change once, so clients revalidate.
- `@asterflow/compression` negotiates `Accept-Encoding` with [`negotiator`](https://github.com/jshttp/negotiator) and decides what to compress with [`compressible`](https://github.com/jshttp/compressible) (mime-db). `CompressibleType` was removed: use `Compressor.compressible`.
- The `MemoryStore` of `@asterflow/session` and of `@asterflow/rate-limit` keep their entries in [`lru-cache`](https://github.com/isaacs/node-lru-cache). Session: `cleanupInterval`, `timer` and `close()` were removed, and `sweep()` returns nothing. Rate limit: `sweepIntervalMs` and `sweepBatchSize` were removed.
- `@asterflow/helmet` no longer validates the CSP grammar. It still refuses unquoted keywords and anything that breaks the header (`;`, `,`, control and non-ASCII characters), but hash lengths, sandbox flags, Trusted Types and WebRTC keywords, `frame-ancestors` sources and empty sources are left to the browser, duplicate sources are only merged when they are identical, and the only warning left is report-only without a reporting directive.
- `@asterflow/rate-limit` picks the client address with [`proxy-addr`](https://github.com/jshttp/proxy-addr), parses `Forwarded` with [`forwarded-parse`](https://github.com/lpinca/forwarded-parse) and canonicalizes IPs with [`ipaddr.js`](https://github.com/whitequark/ipaddr.js). A `Forwarded` header that is not valid RFC 7239 (an unquoted `for=1.2.3.4:80`, an unclosed quote) is ignored as a whole and the socket address is used. `ClientAddress.fromForwarded` and `ClientAddress.fromXForwardedFor` were removed.
- `@asterflow/openapi` converts zod 4 schemas with zod's own Standard JSON Schema (`z.toJSONSchema`) and zod 3 schemas with [`zod-to-json-schema`](https://github.com/StefanTerdell/zod-to-json-schema) instead of reading `_def`. The output follows those converters: `z.object().strict()` documents `additionalProperties: false`, a `z.preprocess` field is not listed in `required`, zod 4 integers carry `minimum`/`maximum`, and types without a JSON form are documented as `{}` without a warning. `zod` (`^3.25.0 || ^4.0.0`) is now a peer dependency of the plugin.
- `@asterflow/auth`: a token source is a plain `AuthTokenReader` function (`source(request)` instead of `source.read(request)`; `kind` and `key` were removed), and `AuthResult`/`AuthTokenSource` are namespaces of functions. `CookieState` of `@asterflow/cookie` is a namespace of functions with the same members. `@asterflow/csrf` has no static classes left (internal only).
- `@asterflow/openapi` documents a TypeBox schema as the JSON Schema it already is, without its `~` keys: `Date`/`bigint`/`Uint8Array` are no longer mapped to string formats.
- `AuthError.JWT_CODES` and `AuthError.STATUS` of `@asterflow/auth` were removed: `error.status` gives the status.
- `@asterflow/http-proxy` sends requests on Node through [`undici`](https://github.com/nodejs/undici) 7 (`request`, the `retry` and `decompress` interceptors) instead of its own `node:http` agents and zlib decoders. `NodeTransport.agent` and `NodeTransport.decoders` were removed. An idempotent request without a body is retried once on a connection reset even on a fresh connection, and a `Content-Encoding` that lists `identity` between real codings is passed through instead of decoded.
- `@asterflow/multipart` no longer ships the generated IANA union of 2,300 MIME types. `KnownMimeType` is a list of common types plus any `type/subtype` with a registered top-level type, and the per-category types (`ApplicationMimeType`, `ImageMimeType`...) were removed.

### Fixed

- On Bun, an upgrade handler that returns `true` without the socket handlers of `upgrades.set()` no longer lets the request reach the routes after the upgrade. Without them the handlers do not run and the request is routed normally.
- On Bun, an upgrade handler that returns `true` without a successful `server.upgrade()` gets the AsterFlow 500 (logged, through `onSend`/`onFinal`) instead of an empty error from Bun.

## 3.0.0-beta.2

### Added

- `new Method({ ..., handler })` declares a finished route in one object, typed as the chain: `path`, `name`, `type`, `use`, `params`, `query`, `schema` and `handler`.

### Breaking

- The `methods` option of `new Method()` is `type`, as the step of the chain. It takes one verb or a list, and `methods` throws a `TypeError`.
- The Express and Fastify adapters were removed: `adapters.express`, `adapters.fastify`, `Runtime.Express`, `Runtime.Fastify`, `createExpressRequest` and `createFastifyRequest`. Use `adapters.node` or `adapters.bun`; the [migration guide](docs/migration/2.x-to-3.0.md#the-express-and-fastify-adapters-were-removed) shows how to move an application route by route.
- `@asterflow/rate-limit` no longer reads the client address from `ip` of the raw request.
- The route table is `app.routes`, a `Routes` of `@asterflow/router`: `app.routes()` is `app.routes.list()`, `app.findRoute()` is `app.routes.find()` and `app.matchRoute()` is `app.routes.match()`. `app.reminist` was removed.
- `RouteMatch` is `Match`. It and `RouteEntry` are exported by `@asterflow/router` instead of `asterflow`. `match.route` is `match.entry.route`, `match.isTemplated` is `match.templated`, `match.isDynamic` is `match.entry.url.ast.isDynamic`, and `match.tryParams()` is a `try` around `match.params`.
- `InferReministContext<typeof app.reminist>` is `InferRoutesContext<typeof app.routes>`.
- Routes run in `Method.run(definition, args)` of `@asterflow/router`. A mixin of the app wraps `run(definition, request, response)` instead of `runHandler`, and a body that cannot be read rejects there with a `BodyReadError` instead of returning the 4xx response. The `readBody` method of the app was removed.
- The protected methods of the app that mixins wrap are `handle`, `send` and `final` instead of `handleRequest`, `handleSend` and `handleFinal`. `final` returns `undefined` when there is no `onFinal` hook. The names `handle`, `run`, `send` and `final` are reserved: a plugin that returns one from `.extends()` is refused.
- `maxBodyBytes`, `drainCap`, `drainTimeoutMs`, `bodyTimeoutMs` and `trustProxy` of the request and of the adapter are in one `limits` object, shared by the requests of the app. `request.maxBodyBytes = n` is `request.limits = { ...request.limits, maxBodyBytes: n }`, and assigning an old field of the request throws a `TypeError`. The options of `new AsterFlow()` did not change.
- `app.middleware({ basePath, controllers })` is `app.group({ basePath, controllers })`: it groups routes and never registered a middleware.
- The driver of an app is created by `adapter.clone(settings)`.
- `request.getPathname()` is `request.getTarget()`, also in `RequestAbstract`: it returns the path and the query. `request.url.getPathname()` did not change.
- `response.getOutgoing()` is `response.serialize()`, now public. `OutgoingHeaders` is `Outgoing`, with `has`, `get`, `set`, `web` and `node` as instance methods.
- `MixinPhase` was removed from `@asterflow/plugin`: `ClassRegistry` does its work. `HookRunner#invalidate()`, `ResolvedPlugin#runnable()` and `ResolvedPlugin#hookBaseArgs()` were removed too.
- `tracer`, `traceSpan` and `TRACE_ENABLED` were removed from `@asterflow/adapter`, and the variable `ASTERFLOW_TRACE` no longer has an effect in the runtime.
- The types `RouteMatchUrl`, `AnyReminist`, `DefaultReminist`, `ExpressListenArgs` and `FastifyListenArgs` were removed or renamed, and `NodeUpgradeContext` has no type parameter. The [migration guide](docs/migration/2.x-to-3.0.md#from-300-beta1) has every old name and its replacement.
- The type parameter of `Routes` is the union of the registered routes. Read them by path with `InferRoutesContext<typeof app.routes>`; `Routes<unknown>` is `Routes`.
- A path that the app did not register is a type error in `InferRoutesContext`, unless a route or group has a path that TypeScript does not know. This includes a route of `group.path()` when the same group also has routes of `controller()`: see [the types of the registered routes](docs/routing.md#types-of-the-registered-routes).

### Fixed

- Apps with many routes that use middlewares need far fewer type instantiations (50 routes with `.use()`: 3.2M to 0.7M), so long `.controller()` chains no longer reach TS2589 as early.
- The editor suggests the options of `new Method({ })`. It suggested nothing while the object had no option.
- The app keeps the types of the routes of a `Router` given to `controller()` or `controllers`: path, verbs, middlewares and responses, also in nested groups. They were lost in `app.controller(router)` and `app.group()`.
- Two verbs on the same path no longer mix their types: `InferRoutesContext` has the union of both.
- `new Router({ use: auth })`, with one middleware outside a list, gives its values to the handlers.
- `app.group({ basePath: 'v1' })`, without the first slash, registers `/v1/...`; those routes never matched.
- A route whose path only has route groups, such as `/(admin)`, answers at `/`. It was skipped or, with `@asterflow/fs`, took the path of the file.
- An async `inject(..., 'before')` callback on a synchronous method no longer ends the process with an unhandled rejection: the error is logged, and the caller that awaits still gets it.
- `request.limits` refuses a limit that is not a number from 0 or `Infinity` with a `TypeError`. `NaN` or `'10mb'` turned the body limit off. The request keeps a frozen copy of the object.
- `response.replaceBody()` keeps the `Content-Type` that followed from the old body, such as `application/json` for an object, and no longer encodes JSON text a second time.
- `response.stream()` after another `stream()` uses the type of the new source, as `send()` does. To keep the type of the old one, use `replaceBody()`.
- A `HEAD` has the `Content-Length` of its `GET` when a mixin of `serialize()` changes the body. `serialize()` now returns the body after `asHead()`; `toResponse()` and `toServerResponse()` leave it out.
- Path params accept `enum[a,b]`, as documented: `/posts/:status.enum[draft,live]` threw when it was registered.
- `@asterflow/openapi` documents an optional segment (`/blog/[[page]]`) as two paths, with and without it.
- On Bun, `maxBodyBytes` above 128 MiB (or `Infinity`) works without `maxRequestBodySize` in `listen()`.

## 3.0.0-beta.1

Published with the npm tag `next`.

### Added

- `Method.query(schema)` and `Method.params(schema)` (and `{ query, params }` options on `new Method(...)`) in `@asterflow/router` and `asterflow`: validate and type query strings and path params with zod 3, zod 4 or `kfg`, returning `422 VALIDATION_FAILED` with `details.issues` on error. Works natively with `@asterflow/fs` routes whose path comes from the filename.
- `@asterflow/openapi`: automatically documents `.params()` and `.query()` schemas as OpenAPI `path` and `query` parameters and adds the `422` response.

## 3.0.0-beta.0

Published with the npm tag `next`.

### Breaking

**Routes and schemas**

- `new Method(verb, { ... })`, `Method.create`, `new Router({ methods })`, `Router.create`, `Router.builder`, `app.method` and `app.router` were replaced by one chain: `new Method({ path }).type().use().schema().handler()`. The old forms throw an error with the replacement.
- The steps of `Method`, `Router`, `Middleware` and `Plugin` return a new object. Ignoring the result loses the step.
- Middleware values are arguments of the handler (`({ userId })`), not `middleware.userId`. `schema` is the parsed value.
- The state of a route is read with `RouteInspector.inspect(route)`.
- `@caeljs/tsh` was replaced by `c` of [`kfg`](https://www.npmjs.com/package/kfg). `zod` and `kfg` are optional peer dependencies.
- Reminist 2.0: a dynamic segment and one that accepts anything cannot share a parent (`/files/:name` and `/files/*`). Registering the same verb and path twice throws.
- A folder or segment in parentheses is a group and is not part of the URL.
- `@asterflow/url-parser` was replaced by `url-ast` 5.

**Errors, bodies and responses**

- Every error is `{ error, code, message, details? }`. Validation issues are in `details.issues` and the 404 code is `ROUTE_NOT_FOUND`.
- A handler that throws answers 500 instead of 400, and the reason is hidden in production.
- Bodies are limited to 1 MiB (`maxBodyBytes`), parsed by `Content-Type` on Bun and Node, and malformed ones answer `400 INVALID_BODY`.
- A handler that returns nothing sends an empty body. Null-body statuses send no body and no default `Content-Type`.
- `response.setCookie` throws for invalid names, values and attributes.

**Application and plugins**

- Plugin hooks and `.extends()` receive one object. `onRequest` also runs when no route matched, and before the body is read.
- `AsterFlow` has one type parameter. `app.plugins` and `app.middlewares` were removed: use `app.plugin(plugin)`.
- The application clones the driver: use `app.driver`. A second `listen()` without `close()` throws.
- `asterflow` is a peer dependency of every plugin.
- multipart has a limit of 50 MiB for the whole body, and `validateFields`, `errorResponse` and `MultipartParser#validateFile` were removed.
- fs: the loose functions moved to the `FsRoutes` class, and the generated manifest registers itself. An application without `path`, `routes` or a manifest does not start.
- CLI: it is only a command. The programmatic exports were removed. Through npm, pnpm or yarn, `init` creates a Node project that does not need Bun.

### Added

- 13 plugins: `auth`, `compression`, `cookie`, `cors`, `csrf`, `helmet`, `http-proxy`, `jwt`, `openapi`, `rate-limit`, `session`, `static` and `websocket`.
- zod 4, next to zod 3.25.67 or later, and `SchemaValidator` for plugins.
- `app.close()`, with a waiting time, and the hooks `onSend`, `onFinal`, `beforeClose` and `onClose`.
- Streaming of requests and responses on the four adapters, `HEAD` from the `GET` route, the `all` verb and `app.matchRoute()`.
- Mixins, to change a framework class for one application.
- `asterflow init` with a choice of plugins, `add`, `list`, `generate --check`, and the experimental `generate --types`.
- OpenAPI 3.1 from zod 3, zod 4 and kfg schemas.

### Security

- One request can no longer stop the URL parser (`url-ast` 5).
- The middlewares of a route also protect it when http-proxy or websocket answers it.
- A validation error never repeats what the client sent.
- An authentication strategy that returns `null`, `undefined` or `false` as the user is always a failure.
- A deleted session is not recreated by a late write.
- http-proxy checks the TLS certificate against the target host.
- The generated projects refuse missing and placeholder secrets.
