# Plan: plugins as thin adapters over maintained dependencies

Worktree: /home/ashu/Documents/AsterFlow/wt-plugins (branch refactor/plugins). Stage: PLAN.

## Audit table

| Plugin | Hand-rolled today | Decision | Justification |
|---|---|---|---|
| jwt | Full JWS/JWK/JWKS stack: Base64Url, JWTAlgorithm (alg table, ECDSA sig sizes), JWTHeader, JWTClaims (exp/nbf/iat/aud/iss), JWTKey (WebCrypto import), JWKSet (remote fetch, cache, rotation), VerifyCache; about 2.2k lines | **jose** (`SignJWT`, `jwtVerify`, `importJWK/PKCS8/SPKI`, `createRemoteJWKSet`, `errors.*`) | panva/jose: zero deps, Web Crypto based, runs on Bun, Node, Deno and edge, ~50M downloads/week, regular releases, audited. Plugin keeps only option mapping, the request/cookie token lookup (AuthChallenge/JWTGuard) and error mapping |
| cookie | CookieParser and CookieSerializer (RFC 6265 parse/serialize, deleted in the follow-up), CookieSigner (HMAC with rotation, custom expiring stamps) | **cookie** (parse/serialize) and **cookie-signature** (sign/unsign) | jshttp/cookie: ~80M downloads/week, ships TS types, pure JS so it works on Bun and Node. cookie-signature is the Express signer (constant-time compare). The embedded expiry stamp and name-bound MAC are not standard: drop them (breaking). Rely on Max-Age plus the signature; document it |
| cors | CorsPolicy, 561 lines: origin syntax regex, alias table, method normalization, async matcher timeout | **keep the core, cut it down** | `cors` (expressjs) is tied to Node req/res, and there is no maintained framework-agnostic CORS lib with types that fits the AsterResponse model. CORS is a header policy, not an algorithm. Remove the alias table (`origins`, `allowHeaders`, ...): it guesses at other libraries' names. Remove the matcher timeout race and the hand-written RFC 6454 origin regex (use `URL` parsing). Target ≤200 lines |
| csrf | CsrfTokens (random + HMAC + timingSafeEqual), origin check | **keep, use node:crypto only**. Optional alternative: `csrf` (pillarjs, tokens) | Token generation is already node:crypto primitives. pillarjs `csrf` is barely maintained, so it does not move risk upstream. Collapse CsrfFailures, CsrfResponse, CsrfSession and CsrfStore into the guard (verbosity) |
| session | SessionIdGenerator, MemoryStore, store checks | **keep** the id generator (`crypto.randomBytes`/`randomUUID`). MemoryStore → `lru-cache` with TTL | isaacs/lru-cache: ~200M downloads/week, TTL and max-size eviction, which our hand-written map lacks unless we add sweeping ourselves |
| rate-limit | MemoryStore (fixed window plus sweeping), RateLimitHeaders (IETF draft), ClientAddress (XFF/Forwarded parsing, IPv6 subnet masking) | MemoryStore → **lru-cache** (TTL). ClientAddress → **proxy-addr** (trust-proxy evaluation, XFF) and **forwarded-parse** for RFC 7239 if `forwarded` stays. IPv6 subnet → **ipaddr.js** | proxy-addr and ipaddr.js: jshttp-maintained, ~40M downloads/week, pure JS. proxy-addr needs `{ connection.remoteAddress, headers }`, so we pass a small shim object. The window algorithm and headers stay ours (a few lines, no standard library fits a non-Express core). Store interface stays pluggable for Redis users (e.g. `rate-limiter-flexible` can be documented as an adapter) |
| compression | Compressor (386 lines) wraps node:zlib: encoding negotiation, thresholds, flush per stream | **keep zlib** (it is the maintained implementation). Accept-Encoding negotiation → **negotiator** | node:zlib is the runtime's own codec, nothing to replace. negotiator (jshttp, ~60M downloads/week) handles q-values. Shrink Compressor: drop the sync/async dual tables if benchmarks allow. Content-type compressibility → **compressible** (mime-db based) instead of the CompressibleType regex |
| helmet | ContentSecurityPolicy builder and validator (329 lines), HelmetHeaders (207 lines) | **helmet** is Express middleware. Use its header computation? Not exposed. → **keep, but shrink**: drop the CSP grammar validation (CSP3 keyword tables, kebab checks) and only serialize directives | Headers are static strings. The validator re-implements a spec and is a source of bugs. Browsers ignore invalid directives, and helmet itself only does light checks. Target about 150 lines total |
| http-proxy | NodeTransport (node:http agents, response decoding table, retry of idempotent methods), HopByHop, ForwardedHeaders, UpstreamTimer | **keep fetch path; NodeTransport → undici** (`request`/`stream` with `Agent`, built-in decompression off, timeouts via `headersTimeout`/`bodyTimeout`) | undici: Node core team, ~30M downloads/week. On Bun, global `fetch` is used (undici's API works but Bun ships its own). Removes the hand-written agent/decoder/timer code. Hop-by-hop list stays (RFC constant, ~10 lines) |
| multipart | MultipartParser (487 lines around busboy: disk spool, save/copy), `types/mime.ts` (2356-line generated IANA union) | busboy stays. **Remove the generated mime union** → plain `string` plus `mime-types`/`mime-db` lookup | The generated file is not maintained by anyone and hurts type-check perf. Do not lose autocomplete: use `` `${string}/${string}` `` with a short literal union for common types (`(string & {})` trick). Trim the parser: save/spool helpers become one function |
| static | StaticRange (Range header), StaticConditional (ETag/If-*), StaticCache, StaticContentType | Range → **range-parser**. Conditional → **fresh**. ETag → **etag**. Content type → **mime-types** (shared with response's MimeTypes) | All jshttp, pure JS, tens of millions of downloads/week, the exact code `send`/`serve-static` use. `send` itself is not used because it writes to Node `res` |
| openapi | SchemaConverter (zod3/zod4/kfg → JSON Schema, 372 lines), Zod4Definition, KfgSchemaReader, ScalarPage | zod4 → **`z.toJSONSchema`** (native in zod 4). zod3 → **zod-to-json-schema**. kfg: the reader is deleted, a TypeBox schema is already JSON Schema if it has one, otherwise move the reader into an optional subpath. Scalar page: **@scalar/api-reference** CDN snippet kept (already thin) | Native and upstream converters track zod releases. Our introspection of `_def` breaks on every zod minor. Also aligns with the router topic removing kfg coupling from core |
| auth | AuthSecret (timingSafeEqual over sha256), Bearer/ApiKey strategies, Guard, Result, Error, TokenSource (~1.1k lines) | **keep** the crypto (two node:crypto calls). Strip the classes: strategies become functions, merge AuthResult/AuthError/AuthTokenSource into one or two files | Nothing standard to delegate besides JWT, which goes through the new jwt plugin. Verbosity is the problem here, not hand-rolled algorithms |
| websocket | Handshake, Upgrader, Connection (283), Heartbeat, Hub, on top of `ws` | **ws stays** on Node, Bun native `Bun.serve` websocket on Bun. Keep WebSocketHandshake: it never computed Sec-WebSocket-Accept (ws and Bun do); it only checks RFC 6455 §4.2.1 before the user's hooks and guards run (see the decision below) | ws and Bun validate only at upgrade time, after the hooks and guards, and answer with plain-text 400s |
| fs | glob/loader/codegen | Glob → **`fs.glob`/`Bun.Glob`**, or **tinyglobby** if Node <22 must be supported | tinyglobby: small, used by Vite, ~20M downloads/week |

## Target design
- Each plugin = options type + mapping onto the dependency + AsterFlow glue (request/response, typed `asterflow.d.ts` augmentation). No re-implementation of RFC algorithms.
- Dependencies are regular `dependencies` of the plugin package (not peers), pinned with caret ranges. Every one is pure JS or Web Crypto, so Bun and Node both work.
- File names ≤2 words, one-word methods, no static-only classes: plain functions or objects.
- Public option types stay explicitly typed (no `any` leaks from deps; re-export jose's `JWTPayload` generics where needed).

## Ordered steps (one commit each)
1. jwt: add `jose`. Rewrite `JWT.ts` (sign/verify/decode) over `SignJWT`/`jwtVerify`, keys via `importJWK`/`importSPKI`/`importPKCS8`/secret `Uint8Array`, JWKS via `createRemoteJWKSet`. Map `errors.JWTExpired` etc. to JWTError codes (keep the codes enum, it is public). Delete Base64Url, JWTAlgorithm, JWTHeader, JWTClaims, JWTKey, JWKSet, VerifyCache, types/algorithm.ts and types/webcrypto.ts. Keep a small verify cache only if jwt-perf-fastpath shows a regression >10%.
2. cookie: `cookie` plus `cookie-signature`. Delete CookieParser, CookieSerializer and most of CookieSigner. Remove the custom expiring signature format (breaking).
3. static: range-parser, fresh, etag, mime-types. Delete StaticRange, StaticConditional, StaticContentType.
4. openapi: `z.toJSONSchema` plus zod-to-json-schema. Delete Zod4Definition and most of SchemaConverter. Delete the kfg reader: KFG support is removed project-wide and a TypeBox schema is passed through as JSON Schema.
5. rate-limit: lru-cache store, proxy-addr + ipaddr.js for ClientAddress.
6. session: lru-cache MemoryStore.
7. compression: negotiator + compressible, shrink Compressor.
8. multipart: remove the generated mime.ts and its script, trim the parser.
9. http-proxy: undici transport, delete the NodeTransport decoder tables. The upload-aware deadline stays (see the status table).
10. websocket: keep the pre-hook handshake validation (decision below); the accept key and the upgrade stay with ws handleUpgrade / Bun native.
11. cors, helmet, csrf, auth: shrink (remove aliases, the timeout race and the CSP grammar validator; merge small classes).
12. fs: native glob.
13. Docs, CHANGELOG, migration.

## Files touched
plugins/*/package.json, plugins/*/src/** (above), bun.lock, scripts/generate-mime-types.ts (delete), docs/plugins.md, docs/security.md, docs/migration/2.x-to-3.0.md, CHANGELOG.md (Unreleased), test/* listed below.

## Breaking changes (CHANGELOG + migration)
- jwt: error messages and some codes may change (we map jose errors). `alg: Ed25519` alias depends on jose support (jose supports `EdDSA` and `Ed25519`). Custom key-object types replaced by jose `KeyLike`/`CryptoKey`.
- cookie: signed-cookie format changes (old signed cookies become invalid; users must re-issue). Expiring-signature option removed.
- cors: alias option names removed.
- helmet: invalid CSP directives are no longer rejected at boot.
- multipart: `MimeType` literal union replaced by a template string plus common literals.
- openapi: zod3 output may differ slightly (zod-to-json-schema). kfg support removed (a TypeBox schema is documented as is).
- rate-limit: `trustProxy` semantics follow proxy-addr (number = hops, string/array = subnets; the latter is a new capability).

## Risks to typing and perf
- jose is async-only (verify returns a Promise) and our JWT verify fast path may be sync: check jwt-perf-fastpath and the perf baselines. jose caches imported keys if we hold the `CryptoKey`, so import once at plugin boot.
- jose generic `JWTPayload` must be intersected with the user's claims type so `request.jwt` autocomplete stays. Add test-d cases.
- Removing mime.ts should improve type-check budgets. Verify autocomplete with `(string & {})`.
- New deps add install size: all are small and zero-dep except undici (Node built-in anyway; could use `globalThis.fetch`'s undici by importing `undici` only on Node).
- Bun compatibility: run every plugin test under both `bun test` and the node runner (the http-proxy-runtimes, multipart-limits-runtimes tests).

## Tests
- Keep behavior tests: jwt*.test.ts, cookie*.test.ts, static*.test.ts, openapi*.test.ts, rate-limit*.test.ts, session*.test.ts, compression*.test.ts, multipart*.test.ts, http-proxy*.test.ts, helmet*, cors*, csrf*.
- Delete the tests that only cover removed internals (e.g. jwt-crypto/jwt-vectors parts testing Base64Url or the alg table, multipart-utils mime, the cors alias cases, the helmet CSP grammar cases). Keep the RFC 7515/7519 vectors as black-box tests through the public API.
- Add: jose error-code mapping, legacy signed cookie rejected, proxy-addr subnet trust, a type-test for the JWT payload generic and multipart mime autocomplete.
- Placement: coordinate with the tests-unification topic (test/logic vs test/types). New files go wherever that topic puts them once it merges; until then, the current folders.

## Docs
docs/plugins.md (per-plugin dependency note and options), docs/security.md (vulnerability responsibility now upstream; keep deps updated), docs/migration/2.x-to-3.0.md, CHANGELOG Unreleased, each plugin README if present.

## Status after the fix stage

| Plugin | Done |
|---|---|
| jwt | jose (earlier). Follow-up: the key/alg and JWKS private-member checks, the algorithm table and the hand-written public-key stripping are gone; `JWTAlgorithmName` lists the names of jose's `JWSAlgorithm` and there is no local algorithm table (with a JWKS, jose matches the algorithm to each key; HMAC only uses `secret`); jose checks the key type when it signs or verifies. `JWTError` is the status/message tables, `from()` (the jose error mapping) and `toResponse()`; `JWTErrorCodes`, `applyHeaders`, `RETRY_AFTER` and `isDelaySeconds` are gone |
| cookie | `cookie` for parse/serialize, `cookie-signature` for sign/unsign; signed expiry stamps and the unsign memo removed. Follow-up: CookieParser, CookieSerializer and the RFC 6265bis policy layer deleted; every plugin calls `parseCookie`/`stringifySetCookie` directly; CookieState and CookieStore are modules of functions |
| static | range-parser, fresh, etag, mime-types, negotiator, lru-cache (TtlMap, StaticBodyCache and StaticContentType removed) |
| compression | negotiator and compressible; CompressibleType removed |
| rate-limit | lru-cache store, proxy-addr, forwarded-parse, ipaddr.js |
| session | lru-cache store (earlier) |
| openapi | zod 4 through Standard JSON Schema / `z.toJSONSchema`, zod 3 through zod-to-json-schema; Zod4Definition and the `_def` walker removed. Follow-up: the kfg reader is deleted (KFG support is removed project-wide); a TypeBox schema passes through as the JSON Schema it is |
| http-proxy | undici 7 (`request`, `retry` and `decompress` interceptors) on Node. The upload-aware deadline stays as a `deadline(ms, onTimeout)` closure: Bun's `fetch` has no timeout option, and undici's `headersTimeout`/`bodyTimeout` do not pause while the client uploads (covered by the slow-upload tests on both transports) |
| helmet | CSP grammar validator removed; only header-breaking input and bare keywords are refused |
| cors | matcher timeout, option aliases and the origin regex removed (`URL` decides). Follow-up: origin/token parsing moved to `corsRules.ts`; CorsPolicy is under 200 lines |
| csrf | CsrfFailures, CsrfDefaults, CsrfFetchMetadata and CsrfSession merged into their owners (14 to 10 files). Follow-up: no static-only class left; CsrfStore, CsrfSession, CsrfOrigin, CsrfTokens, CsrfSettings, CsrfRuntime and CsrfGuard are modules of functions, CsrfFailures a frozen object |
| auth | error codes, default config and AuthSecret merged into their users (12 to 9 files). Follow-up: a token source is a plain `AuthTokenReader` function; AuthResult and AuthTokenSource are namespaces of functions. AuthStrategy stays a class: it is the extension point |
| multipart | IANA union removed (earlier); ParsedFile shortened |
| fs | recursive `readdir` (built in, no dependency) |
| websocket | kept (final decision): WebSocketHandshake never computed Sec-WebSocket-Accept (ws and Bun do). It validates the handshake (method, HTTP version, `Upgrade`, `Connection`, version 13, key) before the user's `upgrade` hook and guards run, so a malformed request never reaches them, and answers with the plugin's JSON errors. Every remaining check maps to RFC 6455 §4.2.1; nothing else is re-implemented |
