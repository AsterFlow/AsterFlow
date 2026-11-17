## STATUS: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16 (fase de testes extensivos).

- `bun test --coverage test/helmet*.test.ts`: 140 pass, 0 fail. % Lines = 100.00 em todos os arquivos de plugins/helmet/src (ContentSecurityPolicy, HelmetHeaders, HelmetPolicy, HelmetResponse, HelmetRuntime, HelmetValidation, helmetExtension, index, types/helmet). % Funcs: HelmetHeaders 95, HelmetResponse 75, HelmetRuntime 90, HelmetValidation 87.5 (artefato do bun com decorators/getters/static; linhas 100%).
- tstyche `test-d/helmet.test-d.ts`: 4 testes / 41 asserções ok.
- eslint escopado: limpo. typecheck filtrado para helmet: sem erros.
- Suite completa `bun test test`: 870 pass, 0 fail (36 arquivos).

coreRequests restantes:
- Filtro das chaves de `decorate` no contexto (HelmetRuntime.register remove `creator`/`version`): o core deveria separar config de decorações no `context` passado aos hooks.

# @asterflow/helmet — estado ao parar

Workflow de origem: `asterflow-plugin` genérico (run wf_822ceb93-5a8).

### Design (fase de pesquisa)

**summary**

Design for @asterflow/helmet. The plugin builds every security header once per app, and once per route override, when the app starts. Headers are written at the single flush point, the private AsterResponse.serialize(), through a per-app mixin. The cors and cookie plugins already use this pattern (plugins/cors/src/controllers/CorsResponse.ts:18-26, plugins/cookie/src/controllers/CookieResponse.ts:74-79). Because of this, every response gets the headers whatever path it took or which plugin built it: 200, 404 (Asterflow.ts:130), 400/500 from the core catch (Asterflow.ts:139-145), 422 (Asterflow.ts:206), short-circuits from other plugins' onRequest (Asterflow.ts:126), and the adapter's own 500 (Adapter.ts:32-35, which builds the response with classes.get(AsterResponse)). Plugin order does not matter.

Per-app state reaches the mixin through the compiled AsterResponse prototype, keyed in a WeakMap, as CookieState does (CookieState.ts:21-45). Per-route overrides are read in onRequest from router.route.extensions.helmet and bound to the response object in a WeakMap. The CSP nonce is created lazily: response.cspNonce generates 128 random bits, base64-encoded, the first time it is read. Until then the CSP header is a precomputed string with no nonce. X-Powered-By is removed both from the Headers object and from the raw Node ServerResponse, because Express sets it with res.setHeader before the handler runs, and writeHead merges previously set headers.

Defaults match helmet v8 exactly: 13 headers, with COEP and Permissions-Policy off. Validation follows helmet's rules, plus HSTS preload checks against the hstspreload.org requirements, and misconfiguration fails app.listen(). A header the handler set explicitly wins over the plugin's value, as in helmet, which runs before the handler. The only exception is X-Powered-By, which is always removed while removal is enabled. I wrote no files. For ai-memory, I queried for prior helmet decisions and found none for this repo; the global rules that apply are no Claude co-author trailer and the research-first loop.

**publicApi**

Package @asterflow/helmet (index.ts). Everything is a class or object; there are no loose exported functions.

1. `export const helmetPlugin = Plugin.create({ name: 'helmet' }).decorate('creator','Ashu11-A').decorate('version', pkg.version).config<HelmetOptions>({}).mixin(HelmetResponse).on('beforeInitialize', (app, ctx, logger) => HelmetRuntime.register(app, ctx, logger)).on('onRequest', (args) => HelmetRuntime.handle(args))`, plus `export default helmetPlugin`. The default config is `{}`: Plugin.build merges shallowly (Plugin.ts:92), so HelmetPolicy applies the defaults itself, per header and per CSP directive.

2. `HelmetOptions` (types/helmet.ts, type-only). Every key is optional. `false` disables the header, `true` means defaults, and an object configures it. Key names follow helmet v8:
   - `contentSecurityPolicy?: boolean | { directives?: Record<string /*camelCase or kebab-case*/, Iterable<string | typeof ContentSecurityPolicy.NONCE> | string | null | typeof ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC>, useDefaults?: boolean /*default true*/, reportOnly?: boolean }`
   - `strictTransportSecurity?: boolean | { maxAge?: number /*31536000*/, includeSubDomains?: boolean /*true*/, preload?: boolean /*false*/ }`
   - `xContentTypeOptions?: boolean`
   - `xFrameOptions?: boolean | { action?: 'deny' | 'sameorigin' /*SAMEORIGIN*/ }`
   - `referrerPolicy?: boolean | { policy?: ReferrerPolicyToken | readonly ReferrerPolicyToken[] /*'no-referrer'*/ }`
   - `crossOriginOpenerPolicy?: boolean | { policy?: 'same-origin' | 'same-origin-allow-popups' | 'noopener-allow-popups' | 'unsafe-none' }`
   - `crossOriginResourcePolicy?: boolean | { policy?: 'same-origin' | 'same-site' | 'cross-origin' }`
   - `crossOriginEmbedderPolicy?: boolean | { policy?: 'require-corp' | 'credentialless' | 'unsafe-none' }` (default false; `true` means require-corp)
   - `originAgentCluster?: boolean`
   - `xDnsPrefetchControl?: boolean | { allow?: boolean }`
   - `xDownloadOptions?: boolean`
   - `xPermittedCrossDomainPolicies?: boolean | { permittedPolicies?: 'none' | 'master-only' | 'by-content-type' | 'all' }`
   - `permissionsPolicy?: false | Record<string, readonly ('self' | '*' | 'src' | `https://${string}` | `http://${string}`)[] | '*' | boolean>` (default false)
   - `xPoweredBy?: boolean` (true means remove; default true)
   - `xXssProtection?: boolean` (sends `0`)

   `HelmetRouteOptions = false | HelmetOptions`. Other exported types: `ReferrerPolicyToken`, `CspDirectives`, `CspSource`, `HelmetHeaderTuple = readonly [name: string, value: string]`.

3. `class ContentSecurityPolicy`:
   - `static readonly NONCE: unique symbol`, a placeholder used in a source list, e.g. `scriptSrc: ["'self'", ContentSecurityPolicy.NONCE]`.
   - `static readonly DANGEROUSLY_DISABLE_DEFAULT_SRC: unique symbol`.
   - `static getDefaultDirectives(): Record<string, readonly string[]>` (returns a fresh copy).
   - `constructor(options)`, which validates and precompiles.
   - `readonly headerName: 'Content-Security-Policy' | 'Content-Security-Policy-Report-Only'`.
   - `readonly usesNonce: boolean`.
   - `value(nonce?: string): string`. Without a nonce it returns the precomputed string with the placeholder dropped. With one, it returns `parts.join("'nonce-"+n+"'")`.
   - `readonly warnings: readonly string[]`.

4. `class HelmetHeaders`: static compilers, one per non-CSP header. For example, `static strictTransportSecurity(opt): HelmetHeaderTuple | null`, `static referrerPolicy(opt)`, `static permissionsPolicy(opt)`, and so on. Each validates its input and returns the precomputed tuple, or null when the header is disabled. Also `static readonly DEFAULTS` (the helmet v8 values).

5. `class HelmetPolicy`:
   - `static for(app: HelmetOptions, route?: HelmetRouteOptions): HelmetPolicy | null`, cached in a WeakMap by the app options object, then by the route options object; `null` when the route passes `false`.
   - `readonly headers: readonly HelmetHeaderTuple[]` (precomputed, CSP excluded).
   - `readonly csp: ContentSecurityPolicy | null`.
   - `readonly removePoweredBy: boolean`.
   - `readonly warnings`.
   - `apply(headers: Headers, nonce?: string): void`. Sets each header only when `!headers.has(name)`, and deletes x-powered-by when removal is on.

6. Route builder, in controllers/helmetExtension.ts with types in types/asterflow.d.ts: `new Method({...}).helmet(false | HelmetOptions)`. This sets `RouteExtensions.helmet?: HelmetRouteOptions` and returns `MethodClass<Props>`, the same pattern as plugins/cors/src/controllers/corsExtension.ts and types/asterflow.d.ts.

7. Response augmentation, in the same d.ts with the generic parameters copied from the cookie d.ts (lines 29-34): `interface AsterResponse { readonly cspNonce?: string }`. It is optional because mixins are per app; at runtime it is a lazy getter that always returns a string.

8. Internal and not exported, following the cors convention: `HelmetResponse`, the mixin, and `HelmetRuntime`, the per-app state, route binding and nonce WeakMaps.

**mechanism**

How the headers reach every response (verified in code):

1. Single flush point. AsterResponse.serialize() (packages/response/src/controllers/Response.ts:160-174) is private in TypeScript only, so mixins can target it at runtime. Mixin.MethodName accepts `string & {}` (packages/plugin/src/mixin/Mixin.ts:7). Both transports call `this.serialize()`: toResponse at Response.ts:176-179 and toServerResponse at Response.ts:181-189. A `@Mixin.around('serialize')` therefore covers Bun, Fastify, Node and Express. The cors plugin (CorsResponse.ts:20-26) and the cookie plugin (CookieResponse.ts:74-79) already wrap serialize the same way. `around` layers compose: ClassRegistry.ts:116-123 nests them and only `overwrite` conflicts (ClassRegistry.ts:105-114), so helmet coexists with cors, cookie and compression.

2. Why not set headers in onRequest. onRequest of plugins registered earlier can short-circuit and skip helmet's hook (Asterflow.ts:123-127). An onRequest hook that throws makes handleRequest reject, and Adapter.dispatch then builds a new 500 through `toErrorResponse(err, logger, this.classes.get(AsterResponse))` (Adapter.ts:32-35, errorHandler.ts:19-24). That response never passed through onRequest, but it is an instance of the app's compiled class, so the serialize mixin still covers it. Every core response comes from `new (this.classes.get(AsterResponse))()`: Asterflow.ts:118 and Adapter.ts:32.

3. Per-app state without plugin context. Mixins do not receive the plugin context (CookieState.ts:12-19). In beforeInitialize, which runs after #applyMixins and after the resolvers (Asterflow.ts:105-115), HelmetRuntime.register(app, context, logger) does three things:
   (a) Compiles `HelmetPolicy.for(context)` and `HelmetPolicy.for(context, entry.route.extensions.helmet)` for each entry of app.routes() (Asterflow.ts:63-65). An invalid option throws a TypeError, which fails listen(), as cors does at CorsRuntime.ts:70-80.
   (b) Stores the state in a `static #states = new WeakMap<object, State>()` keyed by `app.classes.get(AsterResponse).prototype`.
   (c) Logs each warning once.
   The mixin finds the state by walking the prototype chain, as CookieState.of does (CookieState.ts:39-45). The registry compiles one class per app (ClassRegistry.ts:51-61), so two apps sharing a driver stay isolated. An app without the plugin gets the base class (ClassRegistry.ts:57) and is untouched.

4. Per-route override. `.helmet(opts)` is added at runtime with `MethodClass.prototype.helmet = function(o){ return this.extend({ helmet: o }) }` (Method.ts:71-74 `extend`, which Object.assigns into `extensions`), using the corsExtension.ts pattern. Its types come from `declare module '@asterflow/router' { interface RouteExtensions { helmet?: HelmetRouteOptions } interface MethodClass<Props> { helmet(o): MethodClass<Props> } }`, as in cors/types/asterflow.d.ts:191-201. In onRequest, `const o = router?.route.extensions.helmet; if (o !== undefined) #routePolicy.set(response, HelmetPolicy.for(ctx, o))` binds the override, so routes without an override do no work. The 404, 422 and 500 paths of the core reuse the same response object (Asterflow.ts:118-145), so the override still applies there. A route added after listen() is compiled lazily. If it is invalid, logger.error is called once, keyed in a WeakSet like CorsRuntime.ts:129-135, and the app policy is used: failing safe means still sending the headers.

5. Lazy nonce. HelmetResponse declares an undecorated `get cspNonce()`. It becomes an `add` op carrying the getter descriptor (Mixin.ts:157-163, ClassRegistry.ts:145-150). The getter does `#nonces.get(this) ?? set(randomBytes(16).toString('base64'))` using node:crypto. In serialize, `policy.apply(headers, #nonces.get(this))` uses the CSP value with the nonce only if one was generated. Otherwise it uses the precomputed string, so API routes pay nothing per request.

6. X-Powered-By. Express sets it in its init middleware through res.setHeader before the handler. The Express adapter passes that res to toServerResponse (packages/adapter/src/adapters/express.ts:29-30), whose writeHead merges previously set headers (Response.ts:187). So `@Mixin.inject('toServerResponse','before')` calls `info.args[0].removeHeader?.('x-powered-by')` when the active policy has removePoweredBy. The serialize hook also runs `headers.delete('x-powered-by')`, which covers handler-set values on the web Response path.

7. Precedence. Only `if (!headers.has(name)) headers.set(name, value)` runs, so a header the handler set with setHeader (Response.ts:119-137, copied into Headers at :162) wins. That matches helmet in Express, which runs before the handler. Headers is case-insensitive, so the casing of the handler's header does not matter.

8. Plugin definition follows multipart and cors: .config, .mixin, .on('beforeInitialize'), .on('onRequest') (plugins/cors/src/index.ts:19-27, Plugin.ts:36-85). onResponse is not used, because it runs only after a successful handler (Asterflow.ts:134-138).

**specNotes**

Defaults, matching helmet v8 (README, https://github.com/helmetjs/helmet). There are 13 headers:
- Content-Security-Policy: `default-src 'self';base-uri 'self';font-src 'self' https: data:;form-action 'self';frame-ancestors 'self';img-src 'self' data:;object-src 'none';script-src 'self';script-src-attr 'none';style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests`. Directives are joined with ';' and no space; sources with a single space. A directive with an empty value emits only its name.
- Cross-Origin-Opener-Policy: same-origin
- Cross-Origin-Resource-Policy: same-origin
- Origin-Agent-Cluster: ?1
- Referrer-Policy: no-referrer
- Strict-Transport-Security: max-age=31536000; includeSubDomains
- X-Content-Type-Options: nosniff
- X-DNS-Prefetch-Control: off
- X-Download-Options: noopen
- X-Frame-Options: SAMEORIGIN
- X-Permitted-Cross-Domain-Policies: none
- X-Powered-By: removed
- X-XSS-Protection: 0
Cross-Origin-Embedder-Policy is off by default. Permissions-Policy is not part of helmet, so it is off by default; Hono also has no default for it (https://hono.dev/docs/middleware/builtin/secure-headers).

CSP validation, ported from helmet (https://github.com/helmetjs/helmet/blob/main/middlewares/content-security-policy/index.ts):
- Directive names must match `/^[a-z](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/`, then are converted from camelCase to kebab-case. Two keys that normalize to the same name are a duplicate-directive error.
- A value containing ';' or ',' is rejected.
- Bare keywords throw "should be quoted": self, none, unsafe-inline, unsafe-eval, unsafe-hashes, wasm-unsafe-eval, strict-dynamic, report-sample, inline-speculation-rules. So do bare `nonce-` and `sha256-`/`sha384-`/`sha512-` values.
- default-src is required unless set to DANGEROUSLY_DISABLE_DEFAULT_SRC. Setting it to null throws. The sentinel on any other directive throws.
- `null` removes a directive. A policy with no directives left throws.
- `useDefaults: false` starts from an empty policy.
Additions beyond helmet:
- NONCE is allowed only in default-src, script-src*, and style-src* directives.
- CR, LF and other control characters are rejected, to prevent header injection; Headers.set would throw at runtime anyway.
- Warnings: reportOnly without report-uri/report-to (a report-only policy that reports nowhere is useless, CSP3 §3.2 https://www.w3.org/TR/CSP3/#cspro-header); upgrade-insecure-requests in report-only, which is ignored there (https://www.w3.org/TR/upgrade-insecure-requests/#delivery); a value containing 'unsafe-inline' together with a nonce or hash, where browsers ignore 'unsafe-inline' (CSP3 §6.7.3.1).
Nonce: CSP3 §7.? https://www.w3.org/TR/CSP3/#security-nonces says it should be at least 128 bits from a CSPRNG and unique per response. We use randomBytes(16) base64-encoded. The `base64-value` grammar in nonce-source allows + / = (https://www.w3.org/TR/CSP3/#grammardef-nonce-source). The token is emitted as `'nonce-<value>'`.

HSTS, RFC 6797 (https://www.rfc-editor.org/rfc/rfc6797):
- max-age is required and is delta-seconds (§6.1.1). Accept a finite value ≥ 0, apply Math.floor, and otherwise throw "Please choose a positive integer", as helmet does.
- The misspelled keys `maxage` and `includeSubdomains` throw "Did you mean", as helmet does (https://github.com/helmetjs/helmet/blob/main/middlewares/strict-transport-security/index.ts).
- With `preload: true`, require maxAge ≥ 31536000 and includeSubDomains, and throw otherwise. This is the hstspreload.org submission rule (https://hstspreload.org/).
- The header is sent even over HTTP, as helmet does. User agents must ignore it on insecure transport (§8.1), so this is harmless.

X-Frame-Options, RFC 7034 (https://www.rfc-editor.org/rfc/rfc7034):
- Only DENY and SAMEORIGIN are allowed. ALLOW-FROM is unsupported, as in helmet, and throws pointing to CSP frame-ancestors. The action is case-insensitive and emitted in uppercase.
- frame-ancestors overrides XFO in CSP-aware browsers (CSP3 §6.4.2), and the defaults keep the two consistent.

Referrer-Policy (https://www.w3.org/TR/referrer-policy/#referrer-policies):
- Allowed tokens: no-referrer, no-referrer-when-downgrade, same-origin, origin, strict-origin, origin-when-cross-origin, strict-origin-when-cross-origin, unsafe-url, and the empty string.
- An array is joined with ',' as a fallback list. An empty array or duplicate tokens throw, as in helmet.

Cross-origin headers:
- COOP values (https://html.spec.whatwg.org/multipage/browsers.html#cross-origin-opener-policy-value): same-origin, same-origin-allow-popups, noopener-allow-popups, unsafe-none.
- COEP values (https://html.spec.whatwg.org/multipage/browsers.html#embedder-policy-value): require-corp, credentialless, unsafe-none.
- CORP values (https://fetch.spec.whatwg.org/#cross-origin-resource-policy-header): same-origin, same-site, cross-origin. CORP only affects no-cors loads, so it does not break the cors plugin.

Other headers:
- X-Content-Type-Options: nosniff (https://fetch.spec.whatwg.org/#x-content-type-options-header).
- Origin-Agent-Cluster: ?1, a structured-field boolean (https://html.spec.whatwg.org/multipage/browsers.html#origin-keyed-agent-clusters).
- X-Permitted-Cross-Domain-Policies: none, master-only, by-content-type or all, as helmet validates.
- X-XSS-Protection: 0. OWASP recommends disabling the legacy auditor (https://owasp.org/www-project-secure-headers/ and https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html).

Permissions-Policy is a Structured Field dictionary (https://www.w3.org/TR/permissions-policy/#permissions-policy-http-header-field, RFC 9651 https://www.rfc-editor.org/rfc/rfc9651, explainer https://github.com/w3c/webappsec-permissions-policy/blob/main/permissions-policy-explainer.md):
- Keys must match the sf-key pattern `/^[a-z*][a-z0-9_.*-]*$/`.
- Output looks like `camera=(), geolocation=(self "https://a.com"), fullscreen=*`.
- `[]` or false gives `()`; `'*'` or true gives `*`. self and src are bare tokens. Origins must be valid serialized origins (`new URL(o).origin === o`) and are double-quoted. Origins containing `"` or `\` are rejected.

Comparable libraries and what to copy:
- @fastify/helmet (https://github.com/fastify/fastify-helmet): per-route `helmet: false` or an object in route options, and a nonce on `reply.cspNonce`. We mirror these with `.helmet()` and `response.cspNonce`.
- Hono secureHeaders: a NONCE constant plus a context getter, nearly the same defaults, Permissions-Policy support, and X-Powered-By removal. We copy the NONCE-sentinel idea.
- helmet: we copy the exact defaults and the validation rules.

Unknown option keys throw at listen(). The error carries a hint for helmet's legacy aliases: hsts→strictTransportSecurity, noSniff→xContentTypeOptions, frameguard→xFrameOptions, dnsPrefetchControl→xDnsPrefetchControl, ieNoOpen→xDownloadOptions, permittedCrossDomainPolicies→xPermittedCrossDomainPolicies, hidePoweredBy→xPoweredBy, xssFilter→xXssProtection.

**edgeCases**

- 404 with no route matched: the onRequest arg `router` is undefined, so app defaults apply. The core reuses the same response object (Asterflow.ts:130).
- 422 schema failure (Asterflow.ts:206), and the 400/500 branches of the handler catch (Asterflow.ts:139-145): headers are still applied, including any route override bound in onRequest.
- A plugin registered BEFORE helmet short-circuits in onRequest, returning either the same response or a fresh one from classes.get(AsterResponse). Helmet's onRequest never runs, but the serialize mixin still applies the app defaults. The route override is not applied; this is documented.
- Another plugin's onRequest throws. handleRequest rejects, and the adapter builds a 500 through toErrorResponse with the app's compiled class (Adapter.ts:35), so the headers are still present.
- A response object that is not of the app's compiled class (a plain `new AsterResponse()` from user code, or missingHandlerResponse in errorHandler.ts:31-32, which ignores classes): there is no mixin, so no headers. Listed as a core request.
- Handler sets a header explicitly, e.g. setHeader('Content-Security-Policy', ...) or a lowercase 'x-frame-options': the handler's value wins, because Headers.has is case-insensitive.
- X-Powered-By set by the handler, or by Express on raw res: removed in both places. The fake output in tests may lack removeHeader, so use an optional call `removeHeader?.()`.
- Route `.helmet(false)`: no headers at all and X-Powered-By is not removed (helmet parity). cspNonce still returns a nonce, but no CSP is emitted.
- Route override with partial CSP directives, e.g. `{ contentSecurityPolicy: { directives: { frameAncestors: ["'none'"] } } }`: merged per directive over the app's merged directives, with `null` removing one. A header-level object replaces only that header's options. `true` restores helmet defaults for that header.
- The same route-options object shared by two routes compiles once (WeakMap cache) and logs its warnings once per app.
- A route registered after listen() with invalid `.helmet()` options: logger.error is called once (WeakSet) and the app policy is used. The request is not denied.
- Nonce read twice on the same response returns the same value. Two responses get different nonces. Without a read, the CSP header has no 'nonce-' token. A directive whose only source was NONCE becomes an empty directive (e.g. `script-src`), which blocks everything: fail-safe.
- Nonce read but the policy has no NONCE placeholder: the value is returned but not emitted. Warn at register? No; document it instead (it cannot be detected statically).
- reportOnly: true sends the header name Content-Security-Policy-Report-Only and no enforcing header. Warnings are logged for a missing report-uri/report-to and for upgrade-insecure-requests.
- HSTS maxAge 0 is valid and tells browsers to forget the host (RFC 6797 §6.1.1). maxAge 1.9 becomes 1. NaN, Infinity or a negative value throws. preload with maxAge < 31536000 or includeSubDomains false throws.
- Referrer policy given as an empty array, a duplicate token or an unknown token: throws. xFrameOptions action 'ALLOW-FROM' throws with a frame-ancestors hint. A mixed-case action is accepted.
- Permissions-Policy: invalid feature key, a non-origin URL with a path, or an origin with a quote → throws. A single `self` renders `(self)`.
- Unknown top-level option (typo or helmet alias like `hsts`): throws with a 'did you mean'. The same check runs for unknown keys in route options.
- helmetPlugin used twice in the same app: the `add` of the cspNonce getter conflicts. ClassRegistry.lock() throws MixinConflictError on listen() (ClassRegistry.ts:146-148). Test and document this.
- Two apps sharing one driver singleton, one with helmet and one without: each app has its own ClassRegistry, so the app without helmet is untouched (verify like the cors test 'an app without the plugin, sharing the driver').
- Coexistence with the cors and cookie serialize mixins: around-composition order does not affect the result. Cors preflight responses also get the security headers (harmless).
- Plugin.build merges config shallowly (Plugin.ts:92), so `.config({})` is used and all defaults are resolved in HelmetPolicy. User options must never be mutated: copy before normalizing, and keep the option objects frozen so they work as cache keys.

**testPlan**

- Setup, copied from test/cors.test.ts:16-98: Bun-runtime Adapter driver; makeApp(options, {before, after, extra}); listen via Reflect.apply(app.listen, app, [{}]); requests built from app.classes.get(Request); call() = driver.dispatch(req, r => r) followed by r.toResponse().headers; callNode() with a fake ServerResponse {writeHead, end, removeHeader: mock}. Spy on Logger.prototype.warn and Logger.prototype.error.
- Exports: default === helmetPlugin; name 'helmet'; mixins toEqual([HelmetResponse]); defaultConfig {}; HelmetResponse and HelmetRuntime are not among the keys of `import * as helmet`.
- Defaults: on GET 200, assert all 13 headers have exactly the helmet v8 values. Assert the full CSP string, assert COEP and Permissions-Policy are absent, and assert the snapshot matches HelmetHeaders.DEFAULTS.
- Every path has the headers: 404 (unknown path), 422 (route with zod schema and bad body), 500 (handler throws), 400 AST_ERROR if reachable, short-circuit from a plugin registered before helmet returning a new response from instance.classes.get(AsterResponse), short-circuit after helmet returning the same response, adapter 500 from a plugin whose onRequest throws. Each asserts e.g. x-content-type-options === 'nosniff' and the CSP is present.
- Precedence: a handler setting 'content-security-policy' and lowercase 'x-frame-options' keeps its values while the other headers are added.
- X-Powered-By: a handler setting it gets it deleted on the web path. callNode asserts removeHeader was called with 'x-powered-by' and writeHead headers lack it. With xPoweredBy false: not removed and removeHeader not called. Also cover an output object without removeHeader (optional call).
- Per-header disable: each option set to false removes exactly that header. Each option set to an object produces the expected value (SAMEORIGIN→DENY, referrer array joined with ',', COOP/CORP/COEP variants, crossOriginEmbedderPolicy true → require-corp, xDnsPrefetchControl allow → 'on', permittedPolicies, HSTS preload string 'max-age=63072000; includeSubDomains; preload').
- CSP builder: camelCase and kebab-case keys; useDefaults false; null removes a directive; an empty array emits the bare name; DANGEROUSLY_DISABLE_DEFAULT_SRC; getDefaultDirectives returns a copy whose mutation does not affect the defaults; reportOnly header name; iterable (Set) values.
- CSP validation throws, one test per branch with the message asserted: invalid name, duplicate after normalization, ';' or ',' in a value, CR/LF, each unquoted keyword plus nonce-/sha256- prefixes, missing default-src, default-src null, the sentinel on another directive, no directives, NONCE in a non-script/style directive.
- CSP warnings are logged once at listen: reportOnly without report-uri/report-to; upgrade-insecure-requests in report-only; 'unsafe-inline' alongside a nonce.
- Nonce: before any read the header has no 'nonce-'. After `response.cspNonce` is read in the handler, the header contains `'nonce-<n>'` in script-src, n matches /^[A-Za-z0-9+/]{22}==$/ (16 bytes), the value is stable on a second read, two requests differ, and a directive with only NONCE emits a bare `script-src` when no nonce was generated.
- HSTS validation: maxAge -1, NaN or Infinity throws; 1.9 floors to 1; 0 is allowed; `maxage` and `includeSubdomains` typos throw 'Did you mean'; preload with short maxAge or with includeSubDomains false throws.
- Other validators: xFrameOptions 'allow-from' throws and 'Deny' is accepted; referrer empty array, duplicate or unknown throws; COOP/CORP/COEP unknown policy throws; permittedPolicies unknown throws; Permissions-Policy bad key, bad origin, or origin with a path throws, and valid input renders the exact structured-field string (`camera=(), geolocation=(self "https://a.test"), fullscreen=*`).
- Unknown option keys: `{ hsts: {} }` makes listen reject with a hint containing 'strictTransportSecurity'; an unknown key without an alias gives a generic message.
- Routes: `.helmet(false)` sends no security headers; `.helmet({ xFrameOptions: false, contentSecurityPolicy: { directives: { frameAncestors: ["'none'"] } } })` merges with the app config, keeping the other directives and the other headers; the override also applies to a 422 on that route; an invalid route override registered before listen makes listen reject; a route added after listen with an invalid override logs error once across two requests and falls back to the app policy; a shared override object compiles once (HelmetPolicy.for returns the same instance).
- HelmetPolicy.for caching: same app options give the same instance; different route objects give different instances; a false route gives null. apply() on a raw Headers object.
- Isolation: an app without helmet sharing the driver has no security headers; two helmet apps with different configs each get their own (prototype-keyed state).
- A plain `new AsterResponse()` that is not created by the app has no cspNonce and no headers. Registering helmetPlugin twice makes listen reject with MixinConflictError.
- Node path: callNode with defaults asserts writeHead headers contain all the defaults (lowercased keys).
- Coverage: `bun test --coverage test/helmet*.test.ts`, with 100.00% lines on every plugins/helmet/src/**/*.ts. types/helmet.ts is type-only; asterflow.d.ts is ignored by bunfig.
- Type tests (test-d/helmet.test-d.ts, tstyche): app.use(helmetPlugin) and app.use(helmetPlugin, {...}) accept valid config; not callable with `{ xFrameOptions: { action: 'allow-from' } }`, `{ referrerPolicy: { policy: 'nope' } }`, `{ strictTransportSecurity: { maxAge: '1y' } }`; `new Method({path}).helmet(false)` and `.helmet({...})` return MethodClass; `RouteExtensions['helmet']` is HelmetRouteOptions | undefined; `AsterResponse['cspNonce']` is string | undefined; ContentSecurityPolicy.NONCE is accepted inside a directive array; `ContentSecurityPolicy.getDefaultDirectives()` return type.
- Lint and types: `bunx eslint plugins/helmet test/helmet*.test.ts test-d/helmet.test-d.ts`; `bun run typecheck`, filtered to helmet paths; `bunx tstyche test-d/helmet.test-d.ts`.

### Último relatório de implementação/correção

I fixed all 14 round-4 issues, and each fix has a test. Scoped checks: `bun test --coverage test/helmet*.test.ts` gives 140 pass and 0 fail, with 100.00 % Lines on every file under plugins/helmet/src. `bun run typecheck` is clean; it no longer prints errors from other workflows either. `bunx eslint` on the scoped paths exits 0. `bunx tstyche test-d/helmet.test-d.ts` passes 4/4 tests (41 assertions).

The fixes, all in ContentSecurityPolicy.ts unless noted:
- **Keyword lookup:** `DIRECTIVE_KEYWORDS` is now a `ReadonlyMap` and is read with `.get()`. A directive named `constructor` or `toString` now compiles as an unknown directive (tested).
- **Bare keywords:** the "should be quoted" check now runs only in source-list directives, using `KEYWORDS`, plus `require-trusted-types-for` and `webrtc` through `BARE_KEYWORD_FORBIDDEN`.
  - `reportTo: 'none'` now gives `report-to none`, and `reportTo: ['self']` gives `report-to self`.
  - `trustedTypes: ['none','self']` is accepted as bare policy names.
  - `scriptSrc: ['self']` and `webrtc: ['block']` still throw.
- **frame-ancestors:** it now has its own keyword set (`self`, `none`), so `'unsafe-inline'` and hashes are rejected there (tested).
- **sandbox, report-to, report-uri, plugin-types:** these are in `UNQUOTED_ONLY`, so any quoted token throws "takes no quoted tokens".
- **sandbox values:**
  - A value that is not `allow-*` throws "not a sandbox flag".
  - An `allow-*` flag that is not in the HTML list is accepted with a warning: `sandbox flag "..." is not known and may be ignored by browsers`. This keeps newer flags working.
- **Hash length:** a hash must have the right length for its algorithm once `=` padding is removed: 43 characters for SHA-256, 64 for SHA-384 and 86 for SHA-512. Otherwise it throws, for example "must be a base64 SHA-256 digest (44 chars)".
  - Existing tests that used `'sha256-abc'` or `'sha384-x/y+z='` now use digests of the correct length.
- **Regex constants:** they are built from the shared `PREFIX` and `B64` strings. `NONCE_OR_HASH` is gone; the warning check uses `startsWith("'") && NONCE_OR_HASH_PREFIX.test(source.slice(1))`.
- **reportOnly decision:** `useDefaults: false` now ignores the whole base policy, including `reportOnly`. The fallback is `useDefaults ? (base?.reportOnly ?? false) : false`. This matches the existing JSDoc, which I extended, and is documented in the README.
  - Unit tests cover the `useDefaults: false` case, `useDefaults: false` with `reportOnly: true`, and `reportOnly: false` turning off an inherited report-only mode.
  - A new integration test shows that a route of a reportOnly app sends `content-security-policy` and no `-report-only` header, both through `reportOnly: false` and through `useDefaults: false`.
- **README:**
  - The last-resort 500 note now says "(Bun and Fastify adapters)" instead of naming `bareInternalError()`.
  - The Features line now reads "The headers do not depend on plugin order (see Notes for route overrides)".
  - New text covers the HelmetPolicy.for cache, bare tokens outside source lists, sandbox flags, report-only inheritance, and the new validation errors.
- **HelmetPolicy.for:** the JSDoc now says the result is cached by options object identity, so options should be treated as immutable, or `new HelmetPolicy(options)` used for an uncached build.
- **package.json:**
  - I removed the unused `@asterflow/request` dependency. Only package.json changed; I did not run an install.
  - `asterflow` stays a devDependency. Every sibling plugin declares it the same way, and HelmetRuntime only imports a type from it.
- **Tests:**
  - A new socket-free test uses a real `node:http` `ServerResponse` with `X-Powered-By: Express` set before dispatch. The header is removed and `nosniff` is present. With `xPoweredBy: false`, `Express` is kept.
  - A test checks that `scriptSrc: ["'none'", NONCE]` logs the "'none' in script-src is ignored" warning.

One behaviour you might not expect: an unquoted `nonce-...` or `sha256-...` token in `frame-ancestors` gets the generic "should be quoted" message, although quoting it would still be rejected for that directive. It is rejected either way, just with a less precise message.

### Pedidos de mudança no core (acumulados)

- @asterflow/plugin: expose the user's raw plugin config separately from `.decorate()`/`.derive()` values (e.g. `plugin.config` in HookArgs and in beforeInitialize args). Plugins that reject unknown option keys could then validate strictly without filtering decoration keys. Workaround now: HelmetRuntime.register filters HelmetRuntime.DECORATIONS (creator, version), the single source shared with index.ts; a future core decoration would otherwise fail the strict 'unknown option' check.
- Add a public `onSend`/`onFinalize` lifecycle hook that runs for EVERY outgoing response with { request, response, router }: core 404/422/500, plugin short-circuits and adapter 500s. Helmet, cors and cookie all currently mix into the private AsterResponse.serialize (Response.ts:160) to reach a single flush point.
- Make AsterResponse.serialize() `protected` (or document it as a stable mixin target) and export its return type `SerializedResponse`. helmet, cors and cookie each redeclare it locally (e.g. CorsResponse.ts:6-10, CookieResponse.ts:14-18).
- Make a mixin `add` idempotent for the same owner, or have app.use() dedupe the same plugin. Registering a plugin twice throws MixinConflictError at listen (ClassRegistry.ts:146-148).
- Expose a public `app.findRoute(method, pathname)` (CorsRuntime.ts:150-155 already has a TODO(core) for this).
- Expose the matched route (or its extensions) before any onRequest hook runs, and give AsterResponse a back-reference to its request/route (e.g. `response.request` set by handleRequest), or provide priority/ordering for security plugins. A serialize() mixin could then resolve per-route `.helmet()` overrides even when an earlier plugin (CORS preflight, rate-limit 429) short-circuits. Workaround now: falls back to the app policy; README says to register helmetPlugin first.
- Express adapter (packages/adapter/src/adapters/express.ts): call `instance.disable('x-powered-by')`, or expose a hook on the raw ServerResponse. Today helmet mixes into toServerResponse to call removeHeader before writeHead.
- Plugin.build merges config shallowly (Plugin.ts:92). A deep merge, or a `normalize(config)` builder step, would let nested defaults (CSP directives, HSTS options) live in .config() instead of each plugin re-merging them.
- packages/adapter/src/utils/errorHandler.ts bareInternalError(): build the last-resort 500 through the app's AsterResponse class (so serialize() mixins run), or add an onBareError hook; today it is a bare new Response(null, {status:500}) with no security headers.
- packages/adapter/src/utils/errorHandler.ts:31-32 missingHandlerResponse(): builds a plain AsterResponse ignoring `classes`, so mixins (security headers) are skipped. It should take the ClassResolver like toErrorResponse does.

### Última rodada de revisão concluída: r4

#### review:architecture-dx:r4 — nota 9/10

I ran all the scoped checks. `bun run typecheck` reports no errors under helmet paths; the only errors are in test/jwt-crypto.test.ts and test-d/jwt.test-d.ts, which belong to another workflow. eslint is clean (exit 0). `bun test --coverage test/helmet*.test.ts` gives 121 pass / 0 fail, and every file under plugins/helmet/src shows 100.00 in % Lines (the first column, % Funcs, is below 100 for some files, but the rule is about lines). tstyche: 4/4 tests, 41 assertions pass.

All 14 issues from round 3 are fixed:
- Directive-specific quoted keywords: DIRECTIVE_KEYWORDS at ContentSecurityPolicy.ts:14-18, #quoted at :236-242, SOURCE_LIST at :9, and GENERIC_KEYWORD for unknown directives at :20. Tests at helmet-policy.test.ts:154-163.
- Base64 check after the nonce/hash prefix: NONCE_OR_HASH_SOURCE at :41 and :240. Test `'sha256-!!!'` at helmet-policy.test.ts:106.
- 'script-Src' rejected: KEBAB_NAME at :7 and :120. Test at helmet-policy.test.ts:101.
- 'none' warning and de-duplication: :188-205 and :253-255.
- Static nonce warning: :256-258.
- http(s)-only Permissions-Policy origins: HelmetHeaders.ts:188-195. Test at helmet-policy.test.ts:319.
- Streamed body gets the nonce eagerly: HelmetResponse.ts:31-32, plus the README note and test helmet.test.ts:501.
- `nonce-cdn.example.com` and `https://a.test/it'` accepted: :220 and :225-226. Test at helmet-policy.test.ts:167.
- Single route cache: HelmetRuntime keeps only the `invalid` set (:23) and relies on HelmetPolicy.for.
- Integration tests: drop-nonce (helmet.test.ts:473), CSP false on a route (:480), Node writeHead nonce (:487).
- The decorate filter is still a workaround (HelmetRuntime.ts:45 and :52). It belongs in coreRequests, as the previous round recommended.

Conventions are followed:
- Plugin.create, decorate, config, mixin, on (index.ts:20-30).
- Per-app mixin with @Mixin.target, @Mixin.around('serialize') and @Mixin.inject (HelmetResponse.ts:13-43).
- Route extension in the multipart style (helmetExtension.ts and types/asterflow.d.ts:6-16).
- The public API is class-based: ContentSecurityPolicy, HelmetHeaders, HelmetPolicy. The internal classes are not exported (index.ts:8-11).
- Policies are precomputed per app and per route on listen() (HelmetRuntime.ts:51-61). Per request the plugin only does WeakMap lookups and string copies (HelmetPolicy.ts:104-110).

A probe script found one new real defect: a directive named `constructor` crashes with an internal error instead of the plugin's TypeError (verified). That plus a few small cleanups keeps the score below 10.

- [minor] `plugins/helmet/src/controllers/ContentSecurityPolicy.ts:217` — DIRECTIVE_KEYWORDS is a plain object literal, so the `name` lookup also finds inherited properties. A directive key `constructor` passes DIRECTIVE_NAME and KEBAB_NAME, and then `DIRECTIVE_KEYWORDS['constructor']` returns Object.prototype.constructor. The result is an internal crash: `(DIRECTIVE_KEYWORDS[name] ?? KEYWORDS).has is not a function`, instead of a helmet TypeError (verified with a probe script on `{ constructor: ["'self'"] }` and `{ constructor: ['x'] }`). The same lookup is repeated in #quoted at :237.
  - **fix:** Make DIRECTIVE_KEYWORDS a `ReadonlyMap<string, ReadonlySet<string>>` (new Map([...])) and use `.get(name)` at :217 and :237. Alternatively, guard the lookup with `Object.hasOwn(DIRECTIVE_KEYWORDS, name)`. Add a test that `{ constructor: ['x'] }` either compiles as an unknown directive or throws a 'helmet:' TypeError.
- [minor] `plugins/helmet/src/controllers/ContentSecurityPolicy.ts:39` — The regex constants overlap. NONCE_OR_HASH_PREFIX (:39), NONCE_OR_HASH (:42, the same pattern with a leading quote), NONCE_OR_HASH_SOURCE (:41) and NONCE_VALUE (:53) all spell out the nonce/sha prefix or the base64 value. If one of them is changed later, the others will not match it anymore.
  - **fix:** Build them from shared pieces, for example `const PREFIX = String.raw`(?:nonce-|sha(?:256|384|512)-)``, `const B64 = String.raw`[A-Za-z0-9+/_-]+={0,2}``, then `new RegExp(`^${PREFIX}`, 'i')`, `new RegExp(`^${PREFIX}${B64}$`, 'i')` and `new RegExp(`^${B64}$`)`. In #collectWarnings, replace NONCE_OR_HASH with `source.startsWith("'") && NONCE_OR_HASH_PREFIX.test(source.slice(1))`.
- [minor] `plugins/helmet/src/controllers/HelmetPolicy.ts:54` — The public HelmetPolicy.for caches policies in a WeakMap keyed by the identity of the options object. If a caller mutates that object after the first call, later calls return the stale policy (verified: changing xFrameOptions.action from 'deny' to 'sameorigin' still returns DENY). The plugin path is not affected, because register copies the options with Object.fromEntries. The README's Exports section presents HelmetPolicy.for for use outside AsterFlow and does not mention this.
  - **fix:** Document it in the HelmetPolicy.for JSDoc and in the README Exports section: "the result is cached by options object; treat options as immutable, or use `new HelmetPolicy(options)` for an uncached build". Alternatively, freeze or copy the options before caching them.
- [minor] `plugins/helmet/package.json:41` — `@asterflow/request` is declared as a dependency, but nothing under plugins/helmet/src imports it (checked with grep). It is left over from the plugin scaffold. Meanwhile `asterflow` is only a devDependency, although HelmetRuntime.ts:4 imports types from it.
  - **fix:** Remove the `@asterflow/request` dependency. That edits package.json only, so no install is needed and it is within scope. If declaring `asterflow` as a peerDependency is the framework convention, follow it as well (check what the sibling plugins do).

#### review:tests:r4 — nota 9/10

I ran every scoped check myself. `bun test --coverage test/helmet*.test.ts` gives 121 pass and 0 fail, and every file under plugins/helmet/src shows 100.00 in % Lines: ContentSecurityPolicy, HelmetHeaders, HelmetPolicy, HelmetResponse, HelmetRuntime, HelmetValidation, helmetExtension, index and types/helmet. Some files show less than 100 in % Funcs, which this lens does not require. `bun test --rerun-each 5` gives 605 pass and 0 fail, and each file also passes on its own, so the tests are deterministic and do not depend on order. The tests use no sockets, timers or network: the driver is `listen: () => {}` and dispatch goes through `driver.dispatch` (test/helmet.test.ts:16, 109-126). `bunx tstyche test-d/helmet.test-d.ts` passes 4 tests with 41 assertions. `bunx eslint` on the scoped paths exits 0. `bun run typecheck` prints no helmet errors.

All round-3 issues are fixed and tested:
- Per-directive quoted keywords: ContentSecurityPolicy.ts:14-18 and :236-243. Tests at helmet-policy.test.ts:151-164 and :108-111.
- Strict validation of quoted nonces and hashes: helmet-policy.test.ts:103-106.
- Static-nonce warning: helmet-policy.test.ts:207-209.
- 'script-Src' now throws: ContentSecurityPolicy.ts KEBAB_NAME, tested at helmet-policy.test.ts:101.
- The 'none'-ignored warning and de-duplication: tested at helmet-policy.test.ts:205-206 and :171-174.
- wss:// is rejected in Permissions-Policy: HelmetHeaders.ts:191, tested at helmet-policy.test.ts:319.
- The nonce is generated eagerly for streamed bodies: HelmetResponse.ts:155-156, tested at helmet.test.ts:501-512.
- `nonce-cdn.example.com` and URLs that end in a quote are accepted: helmet-policy.test.ts:166-169.
- The double route cache is gone. Only the `invalid` set remains (HelmetRuntime.ts:23, 104-115), and a test checks that the instance is reused (helmet.test.ts:604-617).
- The drop-nonce and no-CSP-nonce route cases are covered: helmet.test.ts:472-485.
- The nonce reaches writeHead on the Node transport: helmet.test.ts:487-499.

The tests check behavior, not just that lines run:
- The helmet v8 defaults are written out by hand in the test (helmet.test.ts:137-150) instead of being compared with the plugin's own constant.
- Headers are checked on 200, 404, 422, 500, adapter 500 and short-circuits from plugins registered before and after helmet (helmet.test.ts:261-309).
- Headers set by the handler win (helmet.test.ts:311-317).
- Per-route merging is checked, including on 422 and 500 responses (helmet.test.ts:552-573).
- A late route with invalid options logs once (helmet.test.ts:575-602).
- Serializing the same response twice keeps one nonce (helmet.test.ts:521-539).

I probed further with a script and found two small validation problems in the CSP token check, plus two minor test gaps. That is why the score is 9 and not 10.

- [minor] `plugins/helmet/src/controllers/ContentSecurityPolicy.ts:217` — Bare tokens in directives that are not source lists are checked against the source-list KEYWORDS set. As a result, `reportTo: ['self']` (verified) and `reportTo: ['none']` throw 'should be quoted ("'self'")'. A report-to value is a bare reporting-group token (CSP3 §6.5.2), and quoting it as the error suggests would make it invalid. `trustedTypes: ['none']` is also a legal bare policy name under the Trusted Types tt-policy-name grammar, and it is rejected the same way.
  - **fix:** Apply the KEYWORDS 'should be quoted' check only when `sourceList` is true. For DIRECTIVE_KEYWORDS directives, check only `require-trusted-types-for` and `webrtc`, where a bare keyword is never valid. Leave report-to, report-uri, sandbox and trusted-types bare tokens alone. Add tests: `reportTo: ['self']` emits `report-to self`, and `scriptSrc: ['self']` still throws.
- [minor] `plugins/helmet/src/controllers/ContentSecurityPolicy.ts:239` — In directives that are not source lists and not in DIRECTIVE_KEYWORDS, every well-formed quoted token passes GENERIC_KEYWORD. This includes known directives whose grammar never allows quotes: `sandbox: ["'self'"]` is accepted and emitted as `sandbox 'self'` (verified), and report-to and report-uri behave the same. A browser treats `'self'` as an unknown sandbox flag and ignores it silently, so the config typo is never reported.
  - **fix:** Add a set of known directives that take no quoted tokens, such as `new Set(['sandbox','report-to','report-uri','plugin-types'])`, and reject quoted tokens in them with a TypeError. Keep GENERIC_KEYWORD for directive names the plugin does not know. Add a validation case: `{ sandbox: ["'self'"] }` throws.
- [minor] `test/helmet.test.ts:116` — Only a hand-made object with a `removeHeader` mock tests the Express X-Powered-By path (helmet.test.ts:116-126 and 328-333). The test checks that removeHeader was called, but the fake writeHead never merges headers that were set earlier. So no test proves that a header set with `setHeader('X-Powered-By', 'Express')` before the handler is missing from the real `node:http` ServerResponse after toServerResponse. That is the exact reason HelmetResponse.ts:164-167 exists.
  - **fix:** Add a socket-free test that uses `new ServerResponse(new IncomingMessage(new Socket()))` from node:http and node:net (the socket is never connected), calls `res.setHeader('X-Powered-By', 'Express')`, dispatches '/hello' with `(r) => r.toServerResponse(res)`, and asserts that `res.getHeader('x-powered-by')` is undefined and `res.getHeader('x-content-type-options')` is 'nosniff'. Also add the reverse case with `xPoweredBy: false`.
- [minor] `test/helmet-policy.test.ts:78` — A route can turn off the report-only mode it inherits (`.helmet({ contentSecurityPolicy: { reportOnly: false } })` on a reportOnly app). This works (verified: headerName is 'Content-Security-Policy'), but no test covers it, so a regression in how `base?.reportOnly` is inherited (ContentSecurityPolicy.ts constructor) would go unnoticed. No test covers the `'none'` warning when it is combined with the NONCE symbol (`['\'none\'', NONCE]`) either.
  - **fix:** In 'a base policy is merged per directive...', assert that `new ContentSecurityPolicy({ reportOnly: false }, base).headerName` is 'Content-Security-Policy'. Add an integration case in which a route of a reportOnly app sends `content-security-policy` and no `-report-only` header. In 'warnings', assert that `csp({ scriptSrc: ['\'none\'', NONCE] }).warnings` contains "'none' in script-src is ignored".

#### review:correctness-security:r4 — nota 9/10

All checks pass for my paths. `bun run typecheck` shows no helmet errors; the only errors are in jwt files owned by another workflow. eslint exits 0. 121 tests pass with 0 failures. Coverage is 100.00 % Lines on every file in plugins/helmet/src. tstyche passes 4/4.

All 14 issues from round 3 are fixed, and each fix is covered by a test:
- Quoted keywords now depend on the directive. ContentSecurityPolicy.ts:14-18 maps require-trusted-types-for, trusted-types and webrtc to their own keywords. :9 limits the source-list rule to source-list directives, :20 and :239 accept generic tokens in unknown directives, and tests are at helmet-policy.test.ts:108-110 and :154-163.
- Nonces and hashes need a full base64 value (:41, :240), and static nonces log a warning (:256-258).
- Names are checked in kebab-case after conversion (:7, :120; test :101).
- A warning is logged for 'none' combined with other sources (:253), and repeated sources are removed (:189-205).
- Permissions-Policy origins must be http or https (HelmetHeaders.ts:191; test :319).
- A streamed body gets its nonce eagerly (HelmetResponse.ts:430; tests helmet.test.ts:501-512).
- `nonce-cdn.example.com` is accepted as a host-source, and so is a URL with a trailing `'` (:220, :225-226; tests :167-168).
- Route policies are cached in one place, with only an `invalid` Set beside it (HelmetRuntime.ts:298, :380).
- The decorate filter is still a workaround (HelmetRuntime.ts:327) and stays a coreRequest.
- New tests cover a route that drops the nonce, a route with CSP off, and the Node writeHead nonce (helmet.test.ts:472-499).

I ran new probes on the CSP edge cases (probe4.ts in the scratchpad). The defaults match helmet v8. HSTS follows RFC 6797 §6.1.1 (a safe integer for `delta-seconds`). The nonce is 128 bits from a CSPRNG (CSP3 §7.2). CR/LF and `;` `,` cannot be injected (:25-27, plus the Headers check at :159). Every response gets the headers: serialize() is the single place where all responses go out, and the adapter's fallback 500 is built from the app's class (packages/adapter/src/utils/errorHandler.ts:22), so it gets them too. The per-request cost is one WeakMap lookup and about 12 `Headers.set` calls.

The issues left are minor. The plugin does not check the grammar of directives that are not source lists, so some invalid policies pass silently and one valid one is rejected. The README also has a wrong function name and a statement that the Notes section contradicts.

- [minor] `plugins/helmet/src/controllers/ContentSecurityPolicy.ts:217` — Bare keywords are rejected in every directive that has no map entry, because the check falls back to the source-list KEYWORDS (`DIRECTIVE_KEYWORDS[name] ?? KEYWORDS`). A probe showed that `reportTo: 'none'` throws 'should be quoted ("'none'")'. That is wrong: report-to takes a reporting group name, which is a plain token (CSP3 §6.5.2), so a group called `none` or `self` is valid. Quoting it as the error suggests would break the directive.
  - **fix:** Run the 'should be quoted' check only when `sourceList` is true, or when the directive has an entry in DIRECTIVE_KEYWORDS: `const keywords = DIRECTIVE_KEYWORDS[name] ?? (sourceList ? KEYWORDS : undefined)` and `if (keywords?.has(token.toLowerCase()) || ...)`. Add a test that `reportTo: 'none'` produces `report-to none`.
- [minor] `plugins/helmet/src/controllers/ContentSecurityPolicy.ts:241` — frame-ancestors is validated as a full source list. A probe showed that `frameAncestors: ["'unsafe-inline'"]` and `["'sha256-abc'"]` are accepted and sent. The grammar in CSP3 §6.4.2 is `ancestor-source-list = ( ancestor-source *( RWS ancestor-source ) ) / "'none'"`, where `ancestor-source = scheme-source / host-source / "'self'"`. Browsers drop the other tokens. The policy then turns into an unintended `'none'`, or a list that is not what the user wrote, and nothing is logged.
  - **fix:** Add `'frame-ancestors': new Set(['self', 'none'])` to DIRECTIVE_KEYWORDS, so it gets the per-directive keyword path. Make sure the nonce/hash branch in #quoted is not reached for it: the existing `if (keywords) return keywords.has(...)` already returns first. Add a validation case for `frameAncestors: ["'unsafe-inline'"]`.
- [minor] `plugins/helmet/src/controllers/ContentSecurityPolicy.ts:239` — sandbox values are not checked. A probe showed that `sandbox: ["'allow-scripts'"]` (a quoted token) and `sandbox: ['allow-everything']` (an unknown flag) are both accepted and sent. The sandbox directive takes HTML sandboxing flags, which are unquoted tokens (CSP3 §6.3.2, HTML iframe sandbox). Browsers ignore a token they do not recognise. The user then gets a stricter sandbox than they configured, with no error or warning.
  - **fix:** Treat sandbox as a known directive. Reject any quoted token, and validate each value against the HTML flag set (allow-downloads, allow-forms, allow-modals, allow-orientation-lock, allow-pointer-lock, allow-popups, allow-popups-to-escape-sandbox, allow-presentation, allow-same-origin, allow-scripts, allow-storage-access-by-user-activation, allow-top-navigation, allow-top-navigation-by-user-activation, allow-top-navigation-to-custom-protocols). For an unknown `allow-*` flag, log a warning instead of throwing, so future flags still work. Add tests for both cases.
- [minor] `plugins/helmet/src/controllers/ContentSecurityPolicy.ts:41` — The length of a hash is not checked against its algorithm. A probe showed that `scriptSrc: ["'sha256-abc'"]` is accepted. A SHA-256 digest is 32 bytes, which is 43 or 44 characters in base64 or base64url (SHA-384: 64, SHA-512: 86 or 88). A truncated or wrong hash can never match a script (CSP3 §6.7.2.6), so a copy-paste typo silently blocks the script.
  - **fix:** In #quoted, after NONCE_OR_HASH_SOURCE matches a `sha*-` token, strip the `=` padding and require the length for the algorithm (sha256: 43, sha384: 64, sha512: 86). Throw a TypeError otherwise, for example: "'sha256-...' must be a base64 SHA-256 digest (44 chars)". Add a validation case for `'sha256-abc'`.
- [minor] `plugins/helmet/src/controllers/ContentSecurityPolicy.ts:109` — `reportOnly` is inherited from the base policy even when `useDefaults: false`. The constructor's JSDoc (:102-103) says `useDefaults: false` ignores both the base and the defaults. A probe built an app with `reportOnly: true` and a route with `{ useDefaults: false, directives: { defaultSrc: ["'none'"] } }`. The route sent `Content-Security-Policy-Report-Only: default-src 'none'`, so a route the user wanted to enforce strictly only reports.
  - **fix:** Choose one behaviour and document it. Either use `useDefaults ? (base?.reportOnly ?? false) : false` as the fallback for reportOnly, or keep inheriting it and fix the JSDoc and README to say that `reportOnly` is always inherited from the app. Add a route test either way.
- [minor] `plugins/helmet/README.md:166` — The README names `bareInternalError()` in `@asterflow/adapter`, but no such function exists. The last-resort fallback is the internal `AdapterErrors.bare()` (packages/adapter/src/utils/errorHandler.ts:39), which is used in bun.ts:31 and fastify.ts:17. There is also a contradiction: line 34 says 'Plugin order does not matter', while line 163 says to register helmetPlugin first so route overrides apply to short-circuits.
  - **fix:** Change line 166 to: 'falls back to a bare `new Response(null, { status: 500 })` (Bun and Fastify adapters)'. Change line 34 to: 'The headers do not depend on plugin order (see Notes for route overrides).'
