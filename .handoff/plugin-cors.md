## STATUS: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16. Fase de testes extensivos: nenhuma mudança necessária.
- Coverage: 100.00% lines / 100.00% funcs em todos os arquivos de plugins/cors/src (CorsPolicy, CorsRuntime, corsExtension, index, types/cors).
- Testes cors: 87 pass / 0 fail. tstyche 6/6 (46 assertions). eslint e typecheck limpos nos caminhos cors.
- Suite completa `bun test test`: 1482 pass / 1 fail (Bun getBody() maxBodyBytes > getBodyStream limit on Bun — fora do cors, timeout 5s).
- coreRequests remanescentes: (2) config do plugin achatada no contexto `plugins` compartilhado (colisão de chaves); bun.lock não regenerado após remoção de @asterflow/adapter e @asterflow/request das dependencies.

---

## STATUS: CLEANUP DONE (fix round 1), 100% lines

Data: 2026-11-16. Cleanup follow-up (adoção das APIs novas do core):
- Removidos CorsAdapter (mixin de Adapter.dispatch) e CorsResponse (mixin de serialize). Plugin não registra mixins.
- Cabeçalhos agora gravados em `.on('onSend', CorsRuntime.finalize, { final: true })`; estado keyed pela instância do app (aviso de driver compartilhado removido).
- `app.findRoute(method, pathname)` substitui a leitura de `app.reminist` (ganha fallback HEAD->GET e 'all'). Testes novos: preflight em rota 'all' com `.cors({origin})`, HEAD em rota GET `.cors(false)`.
- `CorsRequest` = alias de `AnyAsterRequest`.
- Coverage: 100.00% lines em todos os arquivos de plugins/cors/src (CorsRuntime funcs 90.91). Testes cors: 86 pass / 0 fail. tstyche 6/6, eslint e typecheck limpos nos caminhos cors.
- coreRequests resolvidos: (1) serialize null body, (3) dependência runtime do adapter (não há mais uso runtime), findRoute, onSend final.
- coreRequest remanescente: (2) config do plugin achatada no contexto `plugins` compartilhado. `@asterflow/adapter` e `@asterflow/request` removidos das dependencies (fix round 2); bun.lock NÃO foi regenerado — pendente para o dono do lockfile. Funcs 90.91% em CorsRuntime é artefato do Bun (inicializador de campo static conta como função não executada; reproduzido com classe mínima), linhas 100%.

---

# @asterflow/cors — estado ao parar

Workflow de origem: `asterflow-plugins-dev` (run wf_1af13c25-21f).

### Design (fase de pesquisa)

**summary**

Design for @asterflow/cors, based on reading the core, plugin, mixin, response, request and adapter code. No files were edited. Approach: (1) A Fetch-spec CORS policy class (CorsPolicy) that normalises and validates the options once per config and caches the result. (2) An `onRequest` hook that picks the effective options (global settings plus the per-route `.cors()` extension), answers preflights with 204 before the 404 check, and puts the actual-request headers on the shared response object. That covers 200, 404, 422 and handler-500 responses, because all of them reuse the same AsterResponse (core/src/controllers/Asterflow.ts:221-249). (3) A per-app Mixin that wraps `Adapter.dispatch` and adds the same headers again, plus a merged `Vary`, to whatever response is actually sent. This covers the gaps the hook cannot reach: another plugin's onRequest returning a new AsterResponse, a plugin hook throwing (dispatch builds a new 500 in packages/adapter/src/controllers/Adapter.ts:30-42), and a plugin registered before cors short-circuiting before the cors hook runs. A `Vary` set by the handler is merged case-insensitively, not overwritten. Three real limitations were found and are listed in coreRequests. (a) `serialize()` has no null-body handling for 204, so the preflight must use `send('')`. (b) The plugin config is flattened into the shared handler `plugins` context, so keys can collide with other plugins. (c) The adapter is a devDependency of plugins/cors but is needed at runtime for the mixin.

**publicApi**

Exports from plugins/cors/src/index.ts:

```ts
export const corsPlugin = Plugin.create({ name: 'cors' })
  .decorate('creator', 'Ashu11-A').decorate('version', pkg.version)
  .config<CorsOptions>(CorsPolicy.DEFAULTS)
  .mixin(CorsAdapter)
  .on('beforeInitialize', (app, context, logger) => CorsRuntime.register(app.driver, context, logger)) // validates + warns
  .on('onRequest', (args) => CorsRuntime.handle(args))
export default corsPlugin
export * from './controllers/CorsPolicy'      // class CorsPolicy
export * from './controllers/CorsAdapter'     // @Mixin.target(Adapter) class CorsAdapter
export * from './types/cors'                  // types only
```

Types (types/cors.ts):

```ts
export type CorsOriginMatcher = (origin: string, request: AnyRequest) => boolean | Promise<boolean>
export type CorsOrigin = true | '*' | string | RegExp | readonly (string | RegExp)[] | CorsOriginMatcher
export interface CorsOptions {
  origin: CorsOrigin                       // default '*'
  credentials: boolean                     // default false
  methods: readonly string[]               // default ['GET','HEAD','PUT','PATCH','POST','DELETE']; ['*'] allowed
  allowedHeaders?: readonly string[]       // undefined = reflect Access-Control-Request-Headers (default)
  exposedHeaders: readonly string[]        // default []
  maxAge?: number                          // seconds; omitted by default
  preflightContinue: boolean               // default false; true = let an OPTIONS route handle it (headers still applied)
  optionsSuccessStatus: 200 | 204          // default 204
  allowPrivateNetwork: boolean             // default false (Access-Control-Allow-Private-Network)
}
export type CorsRouteOptions = Partial<CorsOptions> | false
export interface CorsHeaders extends Readonly<Record<string, string>> {}   // resolved header map
```

Class CorsPolicy (controllers/CorsPolicy.ts):
- `static readonly DEFAULTS: CorsOptions`
- `static readonly SAFELISTED_METHODS = ['GET','HEAD','POST']`
- `static for(options: CorsOptions, route?: CorsRouteOptions): CorsPolicy | null`: cached in a WeakMap keyed by (config object, route object); returns null when route is `false`.
- `constructor(options: CorsOptions)`: normalises strings (lowercase, strip trailing '/'), copies RegExps without the g/y flags, uppercases methods, lowercases and dedupes header names. Throws TypeError for invalid input (negative or non-integer maxAge, an origin string that is not a serialized origin or '*' or 'null', an empty array).
- `readonly warnings: readonly string[]`: credentials with origin '*' or true, '*' in methods/exposedHeaders together with credentials, 'null' in the allowlist, a RegExp without ^ and $ anchors. Logged once in beforeInitialize.
- `static isPreflight(request): boolean`: method OPTIONS, an `origin` header, and an `access-control-request-method` header.
- `async allowOrigin(request): Promise<string | null>`: the ACAO value ('*', or the request's Origin) or null. A matcher that throws counts as deny.
- `async actualHeaders(request): Promise<CorsHeaders>`: ACAO, ACAC, ACEH, plus Vary.
- `async preflightHeaders(request): Promise<CorsHeaders>`: ACAO, ACAC, ACAM, ACAH, ACMA, the private-network header, plus `Vary: Origin, Access-Control-Request-Method, Access-Control-Request-Headers`.
- `static applyTo(response: AsterResponse, headers: CorsHeaders): void`: calls setHeader for each header and merges Vary case-insensitively with existing keys, deduped and treating '*' as absorbing.

Class CorsAdapter (controllers/CorsAdapter.ts) is a mixin with exactly one decorated member: `@Mixin.around('dispatch') corsDispatch(proceed, request, send)`. Undecorated members would become `add` ops on Adapter.prototype (packages/plugin/src/mixin/Mixin.ts:156-161), so the class must have no helper methods. The helper logic lives in an internal, non-exported `CorsRuntime` class with static methods and WeakMaps (driver -> {config, logger}, request -> CorsHeaders).

Route extension, in controllers/corsExtension.ts and types/asterflow.d.ts:

```ts
MethodClass.prototype.cors = function (this: MethodClass, options: CorsRouteOptions) { return this.extend({ cors: options }) }
declare module '@asterflow/router' {
  interface RouteExtensions { cors?: CorsRouteOptions }
  interface MethodClass<Props extends MethodProps = DefaultMethodProps> { cors(options: CorsRouteOptions): MethodClass<Props> }
}
```

Usage:

```ts
const app = new AsterFlow()
  .use(corsPlugin, { origin: ['https://app.example.com', /^https:\/\/[a-z0-9-]+\.example\.com$/], credentials: true, exposedHeaders: ['X-Request-Id'], maxAge: 600 })
  .controller(new Method({ path: '/public' }).cors({ origin: '*', credentials: false }).handler(({ response }) => response.success({ ok: true })))
  .controller(new Method({ path: '/internal' }).cors(false).handler(...))
```

Register cors first in `.use()` order so its preflight runs before auth or rate-limit. The dispatch mixin still covers a response short-circuited by a plugin registered earlier.

**mechanism**

How the core's request path works, and where the headers have to go:

1. dispatch, at packages/adapter/src/controllers/Adapter.ts:30-42, creates one AsterResponse and passes it to `driver.onRequest`, which is `app.handleRequest` (core/src/controllers/Asterflow.ts:158). If anything throws, dispatch sends a **new** response from `toErrorResponse` (packages/adapter/src/utils/errorHandler.ts:93-108). Headers set earlier on the original object are lost in that case.
2. handleRequest (Asterflow.ts:221-249):
   - Route lookup is by `request.getMethod().toLowerCase()` plus `request.url.getPathname()` (line 222).
   - Every plugin's onRequest runs before the 404 check (226-231). Any returned AsterResponse is sent as-is, and it may be a different object from `response`.
   - The 404 at 233, the AST 400 at 245, the handler-500 at 247 and the 422 at 309 all reuse the same `response`.
   - onResponse runs only on success (238-240). CORS must therefore not depend on onResponse.
3. `AsterResponse.setHeader` (packages/response/src/controllers/Response.ts:119-137) replaces `context` with a spread copy on the same instance, so headers persist through `notFound`, `validationError` and the other status helpers. `json` and `file` also spread `context.header` (66-72, 97-103).
4. `serialize()` (160-174) does `headers.set(k, v)` for each key in `context.header`. Because Headers is case-insensitive, a handler's `vary` or `Vary` key silently overwrites ours (verified in Bun 1.4.0: setting 'Vary' and then 'vary' leaves only the last value). The Vary merge must therefore look up existing keys case-insensitively and write a single canonical key.

Decision 1: an onRequest hook. It is the only place with access to `router` (the RouteEntry carrying `route.extensions.cors`), `instance` (for preflight route lookup), `context` (the per-app config) and `logger`.
- Preflight: `CorsPolicy.isPreflight(request)` is true. The hook looks up the route the browser intends to call with `instance.reminist.find(acrm.toLowerCase(), request.url.getPathname())?.node?.store`; core does the same lookup at line 222. The OPTIONS lookup itself will normally miss.
- The route's `extensions.cors` is merged over the global config.
- If the route has `cors: false`, the hook does nothing: the request falls through to a 404 or to the user's OPTIONS route, and the browser fails the preflight as it should.
- If preflightContinue is false, the hook returns `response.status(optionsSuccessStatus).send('')` with the preflight headers. This happens before the 404 check, so unknown paths get a 204 too.
- Actual requests: the hook computes `actualHeaders`, applies them to `response` and stores them in a WeakMap keyed by the request. The adapter passes the same request object to `onRequest`, the hooks and `dispatch`; core reassigns `request.url` but not the object.

Decision 2: a Mixin wrapping `Adapter.dispatch`. Per-app mixins are compiled in `listen()`, and `classes.upgrade(this.driver)` is applied (Asterflow.ts:196-205; ClassRegistry.upgrade, packages/plugin/src/mixin/ClassRegistry.ts:68-86, copies the `adapters.node` singleton layer, so other apps are not affected). `around` gets `(proceed, request, send)` with `this` = driver (ClassRegistry.ts:117-123). The wrapper:
- calls `proceed(request, async (response) => { CorsPolicy.applyTo(response, headers); return send(response) })`;
- takes `headers` from the request WeakMap, or, if the hook never ran (a plugin registered earlier short-circuited or threw), computes them from the global config stored for `this` in a WeakMap<driver, state> filled in beforeInitialize. `send` is awaited by dispatch (Adapter.ts:32-35), so an async origin matcher is fine;
- leaves the wrapped `send` itself un-wrapped in try/catch, so dispatch's own fallback to the 500 (Adapter.ts:33-41) still works and that 500 gets CORS headers too, because it also goes through the wrapped send.

Applying the headers twice is idempotent: setHeader overwrites with the same values, and the Vary merge dedupes.

Why not other hooks:
- onResponse does not run on errors.
- An `AsterResponse.serialize` mixin has no access to the request, and it is private.
- An `AsterFlowInstance.handleRequest` around would miss the dispatch-level 500.
- Monkey-patching `app.driver.onRequest` in beforeInitialize is not the repo's idiom.

The Adapter mixin needs a runtime import of `Adapter` from '@asterflow/adapter', which is currently only a devDependency of plugins/cors (see coreRequests). The plugin config is the per-app `context` from `use()` (Asterflow.ts:188). It is resolved in beforeInitialize (Asterflow.ts:216, hook signature in packages/plugin/src/types/plugin.ts) to build CorsPolicy, log warnings, and throw early on invalid options.

Route extension: the multipart pattern, `MethodClass.prototype.x = function (o) { return this.extend({ x: o }) }` (plugins/multipart/src/controllers/multipartExtension.ts:6-8, Method.extend at packages/router/src/controllers/Method.ts:70-75), plus a `declare module` in a .d.ts imported by index (plugins/multipart/src/types/asterflow.d.ts:36-48, index.ts:3,6). Policies are cached per (config, route options) in nested WeakMaps, as in multipart `parserFor` (plugins/multipart/src/index.ts:26-35).

Gotchas:
- `@Mixin.target` turns every undecorated method into an `add` op (Mixin.ts:156-161), so CorsAdapter must contain only the decorated around method.
- Request header names are lowercased by every adapter (packages/request/src/utils/headers.ts:5-8, adapters/bun.ts:104-106), so read `origin`, `access-control-request-method` and `access-control-request-headers` in lowercase.

**specNotes**

Sources: Fetch Standard, CORS protocol, https://fetch.spec.whatwg.org/#http-cors-protocol (HTTP requests #http-requests, HTTP responses #http-responses, new header syntax #http-new-header-syntax, CORS check #cors-check, CORS-preflight fetch #cors-preflight-fetch, CORS protocol and HTTP caches #cors-protocol-and-http-caches). Also: MDN https://developer.mozilla.org/en-US/docs/Web/HTTP/CORS and https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Access-Control-Max-Age; PortSwigger https://portswigger.net/web-security/cors; OWASP https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html#cross-origin-resource-sharing; Private Network Access https://wicg.github.io/private-network-access/.

Rules:
1. Access-Control-Allow-Origin (ACAO) has exactly one value: `*`, `null`, or the serialized origin (scheme://host[:port], no trailing slash, no path). Never send a list. Reflect the request's `Origin` only after it matches.
2. With credentials, ACAO must not be `*`. The Fetch CORS check fails if ACAO is `*` and credentials mode is "include". So when `credentials: true` and origin is `'*'` or `true`, the plugin reflects the matched origin and logs a warning at init. This is the "never reflect `*` with credentials" requirement.
3. Access-Control-Allow-Credentials (ACAC): the only valid value is `true`, case-sensitive. Omit the header otherwise; never send `false`.
4. In ACAM, ACAH and ACEH, `*` is a wildcard only for requests without credentials; with credentials it is the literal name "*". The spec's wording: "the value `*` counts as a wildcard for requests without credentials". With credentials the plugin therefore:
   - reflects the requested method instead of `*` in methods;
   - reflects the requested headers instead of `*` in allowedHeaders;
   - drops `*` from exposedHeaders, with a warning.
   Also, `Authorization` is never covered by the `*` in ACAH (#http-new-header-syntax), so when `*` is configured and `authorization` is requested, list `Authorization` explicitly.
5. A preflight is `OPTIONS` with `Origin` and `Access-Control-Request-Method`. It must get an ok status (200-299). Spec: "restricted to an ok status, e.g., 200 or 204". It carries no credentials or cookies, so auth must not reject it, which is why cors must run first. ACAM and ACAH are only meaningful on the preflight response. ACEH is only meaningful on the actual response.
6. Method and header lists use HTTP token syntax (RFC 9110 §5.6.2 tchar), comma-separated. Normalise Access-Control-Request-Headers by splitting on ',', trimming, lowercasing, keeping only tokens matching /^[!#$%&'*+.^_`|~0-9a-z-]+$/, and deduping. A malformed request then cannot inject anything into the reflected header.
7. Method matching is case-sensitive after normalisation. Fetch normalises DELETE, GET, HEAD, OPTIONS, POST and PUT to uppercase but not PATCH (#concept-method-normalize), so browsers send `PATCH`. Uppercase configured methods; the defaults are uppercase.
8. GET, HEAD and POST are CORS-safelisted methods (#cors-safelisted-method). They are always allowed by the browser, so listing them is harmless.
9. Access-Control-Max-Age is in delta-seconds; the default is 5s ("5 by default"). Browsers cap it: Chromium at 7200, Firefox at 86400 (MDN). Emit it only when configured, as a non-negative integer, so 0 is valid and disables caching.
10. Caches (#cors-protocol-and-http-caches): when ACAO depends on Origin, send `Vary: Origin` even on responses where the origin is not allowed or where there is no `Origin` header. Otherwise a shared cache can serve a response without ACAO to an allowed origin, or the reverse. Preflight responses also need `Vary: Access-Control-Request-Method, Access-Control-Request-Headers` when ACAM or ACAH are reflected. The user explicitly asked for `Vary: Origin` on every response, including errors and 404s, so emit it always (the spec allows extra Vary; it only costs cache efficiency). Merge with an existing Vary, never clobber it; if Vary is `*` keep `*`.
11. Origin `null` is sent by sandboxed iframes, file: URLs and some redirects. An attacker can produce it, so match `'null'` only if the user lists it explicitly, and warn (PortSwigger, OWASP).
12. Origin matching must be exact against the normalised origin, never a substring or prefix. Strip the g/y flags from a RegExp (stateful lastIndex) and warn when it is not anchored with ^ and $ (`/example.com/` matches `evil-example.com.attacker.net`).
13. Disallowed origin: send no ACAO/ACAC/ACEH (only Vary). Do not answer 403; the browser enforces CORS, and the server should not reveal the allowlist. For preflight, still return the ok status with no CORS headers: the browser fails it, which is the behaviour of the expressjs/cors default (https://github.com/expressjs/cors#configuration-options).
14. Private Network Access (optional, off by default). If `allowPrivateNetwork` is set and the request has `Access-Control-Request-Private-Network: true`, answer the preflight with `Access-Control-Allow-Private-Network: true` (WICG PNA).
15. 204 responses must have no body (RFC 9110 §15.3.5). Fetch's Response constructor throws for a null-body status with a non-null body. Use `send('')`: Node's ServerResponse drops the body for 204, and Bun accepts '' (verified with Bun 1.4.0 `new Response('', {status:204})`). Never leave the body undefined: serialize would produce the string "undefined" (Response.ts:172, verified).

**edgeCases**

- No Origin header (same-origin or server-to-server): no ACAO/ACAC/ACEH, only Vary: Origin. The request is not a preflight even if it is OPTIONS with Access-Control-Request-Method.
- OPTIONS with Origin but no Access-Control-Request-Method: not a preflight. It is routed normally (404 or the user's OPTIONS route) and gets the actual-request headers.
- Preflight to an unknown path: 204 from onRequest, with headers from the global config (never reaches the 404 at Asterflow.ts:233).
- Preflight whose target route (looked up with the Access-Control-Request-Method method) has .cors(false): no short-circuit, so it falls through to 404 or the user's OPTIONS route, with no CORS headers.
- Preflight whose target route has a .cors({...}) override: the route options are merged over the global config, e.g. a route that only allows origin X while the global config allows '*'.
- preflightContinue: true: the onRequest hook only sets headers on `response` and returns nothing, so the user's OPTIONS route (or a 404 that carries the headers) answers.
- optionsSuccessStatus 200 (for legacy clients) versus 204: both use send(''), never undefined.
- Disallowed origin on an actual request: response unchanged except for Vary. Disallowed origin on a preflight: 204 with Vary only.
- credentials:true with origin '*' or true: reflect the request's Origin, add ACAC: true, and log a warning once at beforeInitialize. Never send ACAO: *.
- credentials:true with methods ['*']: ACAM reflects Access-Control-Request-Method. With allowedHeaders ['*']: ACAH reflects the request headers. With exposedHeaders including '*': the '*' is dropped, with a warning.
- allowedHeaders undefined (the default): reflect Access-Control-Request-Headers after token sanitisation. An empty or absent request header means no ACAH header at all.
- allowedHeaders ['*'] without credentials but with 'authorization' requested: ACAH is '*, Authorization', because * does not cover Authorization.
- Request headers with mixed case, whitespace, duplicates or invalid tokens (e.g. 'X-A, x-a ,  bad header, ;') become 'x-a' only.
- Origin string config normalisation: 'https://App.Example.com/' is stored as 'https://app.example.com'. An invalid config string (with a path, or not a URL) throws a TypeError at construction or beforeInitialize. The request Origin is compared as sent (browsers already serialise it lowercased).
- Origin 'null': matched only when 'null' is listed explicitly, with a warning. Never matched by origin: true? No: origin: true reflects anything including 'null'. Document this; the warning covers the credentials case.
- RegExp with the g flag: repeated tests must not alternate true/false (lastIndex). The policy clones the RegExp without g/y. An unanchored RegExp logs a warning.
- Mixed array of string and RegExp origins.
- Async matcher (origin, request) => Promise<boolean>: awaited. A matcher that throws or rejects counts as deny and logs logger.error; it never becomes a 500.
- Handler that sets its own Vary ('Accept-Encoding', or the lowercase key 'vary'): the result is 'Accept-Encoding, Origin' under a single key, because serialize's Headers.set is case-insensitive and would otherwise keep only the last key.
- Existing Vary: '*' stays '*'.
- Handler throws: the 500 reuses `response` and keeps the CORS headers (Asterflow.ts:247).
- Schema failure: the 422 (Asterflow.ts:309) keeps the CORS headers.
- Route not found: the 404 (Asterflow.ts:233) keeps the CORS headers.
- Another plugin registered before cors returns a new AsterResponse from onRequest (e.g. rate-limit 429), so the cors onRequest never runs: the dispatch mixin computes the headers from the global config and applies them.
- Another plugin's onRequest throws, so dispatch builds a new 500 (Adapter.ts:35): the dispatch mixin still applies the headers, because that 500 goes through the wrapped send.
- Two apps sharing one Adapter instance (as in test/mixin.test.ts:153): the per-driver WeakMap is keyed by app.driver, a per-app Object.create, so configs never leak between apps. An app without corsPlugin gets no headers.
- Plugin config is flattened into the handler `plugins` context (Asterflow.ts:213): cors keys like origin, methods, credentials and maxAge may collide with other plugins. See coreRequests.
- maxAge 0: emitted as '0'. maxAge negative, non-integer or NaN: TypeError.
- methods given in lowercase, e.g. ['get','patch']: emitted uppercase.
- Access-Control-Request-Private-Network: true with allowPrivateNetwork false: header not emitted. With true: emitted on the preflight only.
- Multiple .use(corsPlugin) on one app: two around layers. The result stays consistent because applyTo is idempotent and the Vary merge dedupes; document as unsupported.

**testPlan**

- Harness (test/cors.test.ts), copied from test/mixin.test.ts:144-167: `const driver = new Adapter({ runtime: Runtime.Node, listen: () => {} })`, `new AsterFlow({ driver }).use(corsPlugin, cfg).controller(...)`, `await Reflect.apply(app.listen, app, [{}])`, and a request built with `new (app.classes.get(Request))(raw, { getBody, getHeaders: () => Object.fromEntries(raw.headers), getMethod, getPathname })` dispatched through `app.driver.dispatch(request, (r) => r)`. Assert on `r.getStatus()`, `r.context.header[...]` and, for serialization, `r.toResponse().headers.get(...)` (case-insensitive and proves the Vary merge survives serialize). Import from '../plugins/cors/src/index' and the core/packages sources as the existing tests do.
- Default config with an actual GET from https://a.test: 200, ACAO '*', no ACAC, Vary 'Origin'.
- No Origin header: no ACAO, Vary 'Origin'.
- String allowlist: an allowed origin is reflected; another origin gets no ACAO but still Vary. Config 'https://A.test/' matches the request origin 'https://a.test' (normalisation).
- Array with string and RegExp: both kinds match. A g-flag RegExp tested 3 times in a row stays true.
- Function matcher, sync and async: true reflects, false denies, a throw or rejection denies and calls logger.error (spy on app.logger child or console via spyOn and mute).
- origin: true reflects any origin.
- credentials:true with origin '*': ACAO equals the request origin (never '*'), ACAC 'true', and the warning is logged at listen (spyOn logger.warn).
- Preflight to an existing route (OPTIONS with access-control-request-method PUT and request headers 'X-A, Content-Type'): status 204, body '', ACAM 'GET, HEAD, PUT, PATCH, POST, DELETE', ACAH 'x-a, content-type', Vary 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers'. maxAge emitted when configured, absent when not.
- Preflight to an unknown path: 204 (not 404).
- Preflight with optionsSuccessStatus 200: 200.
- Preflight with preflightContinue true and no OPTIONS route: 404 that carries ACAO; with a user OPTIONS route: the handler runs (its body) and ACAO is present.
- Preflight with a disallowed origin: 204, no ACAO/ACAM, Vary present.
- Preflight with credentials and methods ['*'] / allowedHeaders ['*']: ACAM equals the requested method and ACAH equals the requested headers. Without credentials, ACAH '*' and with authorization requested ACAH includes 'Authorization'.
- Preflight with invalid request header tokens: they are sanitised out. With no access-control-request-headers: no ACAH.
- allowPrivateNetwork true plus the access-control-request-private-network header: ACAPN 'true'; false: absent.
- OPTIONS with Origin but without access-control-request-method is not treated as a preflight (404 with ACAO).
- Route override: `.cors({ origin: 'https://only.test' })` route versus global '*'. An actual request from another origin gets no ACAO. A preflight with ACRM GET for that path uses the route policy.
- `.cors(false)`: an actual request gets no CORS headers at all. A preflight targeting it gets 404 with no ACAO.
- Error paths keep the headers: a handler that throws gives 500 with ACAO and Vary (mute console.error); a zod v3 schema failure gives 422 with ACAO; an unknown GET path gives 404 with ACAO and Vary.
- Vary merge: a handler doing `response.setHeader('vary', 'Accept-Encoding')` ends with `toResponse().headers.get('vary') === 'Accept-Encoding, Origin'` and exactly one vary key in context.header. A handler Vary '*' stays '*'.
- Dispatch-mixin fallback: a plugin registered BEFORE cors whose onRequest returns `new AsterResponse().status(429).send('x')` gives 429 with ACAO (computed from the global config). A plugin registered after cors whose onRequest throws gives a dispatch-level 500 with ACAO.
- Per-app isolation: an app without corsPlugin sharing the same `driver` gets no ACAO, and `driver.classes.get(AsterResponse)` is untouched.
- Exposed headers: exposedHeaders ['X-Id'] gives ACEH 'X-Id' on actual responses and not on the preflight. With credentials plus '*', the '*' is dropped and the warning is logged.
- Unit tests (test/cors-policy.test.ts) on CorsPolicy directly, to reach every branch: constructor validation throws (bad origin string with a path, invalid URL, negative or fractional maxAge, empty origin array); the warnings list (null origin, unanchored RegExp, credentials wildcard); `CorsPolicy.for` caching returns the same instance for the same (config, route) and null for false; `CorsPolicy.isPreflight` truth table; the `applyTo` Vary merge with no existing Vary, an existing 'Vary', an existing lowercase 'vary', duplicates, and '*'.
- Coverage gate: `bun test --coverage test/cors*.test.ts` must show 100.00 % Lines for every file under plugins/cors/src (types/cors.ts and asterflow.d.ts may have no row). Avoid unreachable defensive branches; if one is unavoidable, cover it with a unit test rather than an ignore comment.
- Type tests (test-d/cors.test-d.ts, tstyche, style of test-d/multipart.test-d.ts): `app.use(corsPlugin, { origin: ['https://a'], credentials: true })` compiles and `{ origin: 1 }` raises an error; `new Method({ path: '/x' }).cors(false)` and `.cors({ maxAge: 10 })` return MethodClass and still chain to `.handler`; `expect<CorsOrigin>().type.toBeAssignableFrom(/re/)`, also for async matchers; `CorsPolicy.for` returns `CorsPolicy | null`.
- Lint and typecheck: `bunx eslint plugins/cors test/cors*.test.ts test-d/cors.test-d.ts`; `bun run typecheck` filtered to plugins/cors and the cors tests.

### Último relatório de implementação/correção

Round 4: all 6 issues are fixed.

1. The caller-supplied `info` parameter is gone.
   - `CorsRequestInfo` now has `readonly request: CorsRequest`. `inspect()` returns a frozen object and records it in a private WeakSet.
   - `headers`, `actualHeaders` and `preflightHeaders` now take `(target: CorsRequest | CorsRequestInfo, logger?)`.
   - `target` is resolved by a private `#infoOf`. It does not use `'preflight' in target` as suggested. Only objects that `inspect()` created count as info; anything else is treated as a request. A request object that happens to have a `preflight` property is therefore never mistaken for an info. A hand-built info cannot pair one request's Origin with another request in the matcher; it fails with a TypeError, and a test covers this.
   - The matcher always receives `info.request`.
   - `headers()` is now `async`, so failures always come back as a rejected promise.
   - CorsRuntime calls `policy.headers(info, state.logger)`.
   - The README example is updated.
   - The type tests cover the new signatures and assert `not.toBeCallableWith(request, undefined, info)` for all three methods.

2. Logger type: `export type CorsLogger = Pick<PluginLogger, 'error'>` is now in types/cors.ts and used in every public signature; the private `CorsErrorLogger` is removed. A new tstyche test shows that `app.logger`, `PluginLogger` and a plain `{ error }` object are assignable to it, and that an object with only `warn` is rejected.

3. CorsResponse is kept as the workaround. The README now calls it temporary, and it is listed in coreRequests.

4. New test in `test/cors.test.ts`: another plugin's `onSend` throws, the response is 500, and it still has ACAO '*' and `Vary: Origin`. A preflight variant expects the full preflight Vary.

5. The tautological undici assertion is removed. A comment now points to `cors-runtime.test.ts`, which tests the real Node, Express and Fastify servers.

6. The `isPreflight` absence assertion is removed from test-d.

New unit tests:
- `inspect()` is frozen, carries its request, and `headers()` reuses it without calling `getHeaders()` again.
- The matcher receives `info.request`.
- A hand-built info is rejected.

Checks:
- `bun test --coverage test/cors*.test.ts`: 85 pass, 0 fail. The % Lines column is 100.00 for every file under plugins/cors/src.
- eslint on the cors paths exits 0.
- tstyche: 6 tests and 46 assertions pass.
- `bun run typecheck`: no errors in cors paths.

### Pedidos de mudança no core (acumulados)

- @asterflow/response AsterResponse.serialize() (packages/response/src/controllers/Response.ts:160-174): emit a null body for null-body statuses (101, 103, 204, 205, 304) and for HEAD responses. Today an undefined body becomes the string 'undefined' (Response.ts:172), and `toResponse()` on a spec-strict Fetch implementation (undici/Node) throws for 204 with any non-null body. The cors plugin works around this with `send('')`.
- @asterflow/response AsterResponse.serialize(): emit a null body for null-body statuses (101/103/204/205/304) and HEAD; today an undefined body serializes to the string 'undefined' and spec-strict Fetch Response throws for 204 with a body. cors works around it with send('').
- AsterFlow should expose a public findRoute(method, pathname) so the plugin can stop reaching into app.reminist (CorsRuntime.#findRoute, marked TODO(core)).
- AsterResponse.serialize() (packages/response) should send a null body and no default Content-Type for null-body statuses (204, 205, 304); currently an empty body is serialized as '' plus text/plain, which undici rejects. Once shipped, remove plugins/cors/src/controllers/CorsResponse.ts and its mixin registration in plugins/cors/src/index.ts (.mixin(CorsAdapter, CorsResponse) -> .mixin(CorsAdapter)).
- AsterResponse.serialize() should emit a null body and no Content-Type for null-body statuses (101/103/204/205/304); noContent() and any handler 204 currently produce body '' which undici (Node/Fastify toResponse) rejects with 'Invalid response status code 204'. The cors plugin works around it only for its own preflights via a serialize mixin.
- AsterResponse.serialize() should emit a null body and no Content-Type for null-body statuses (101/103/204/205/304); noContent() has the same bug. The cors plugin currently works around it with the internal CorsResponse mixin.
- AsterResponse.serialize() should itself send a null body and drop the default text/plain Content-Type for null-body statuses (204/205/304). Today `send('')` on a 204 produces body '' + text/plain, which undici (Node/Fastify toResponse) rejects with 'Invalid response status code 204'. The cors plugin works around it with a serialize mixin, but a response built with a plain `new AsterResponse()` (not the app class) bypasses per-app mixins.
- Asterflow.handleSend: when an onSend hook throws, the replacement 500 should still pass through the remaining onSend hooks (or at least through plugins registered as 'always run'). Until then, @asterflow/cors deliberately keeps wrapping Adapter.dispatch (CorsAdapter mixin) instead of using onSend, so that the 500 still gets CORS headers.
- Decision recorded: cors keeps the dispatch mixin (option a) rather than migrating to the uncommitted onSend hook; revisit migration only if handleSend's replacement 500 runs remaining onSend hooks.
- Expose a public AsterFlow.findRoute(method: string, pathname: string): RouteEntry | undefined and use it in handleRequest, so plugins (cors preflight lookup by Access-Control-Request-Method) stop calling app.reminist.find directly.
- Expose a public `app.findRoute(method, pathname)` (or pass `router` for the requested method to onRequest on preflight) so CorsRuntime need not read the core-internal `app.reminist` for preflight route lookup and the dispatch-time recompute.
- Optional core hook: an `onSend`/`onError` plugin lifecycle hook that runs on every outgoing response (404, short-circuit, 422, 500 and the dispatch-level 500), receiving request and final response. Plugins like cors, rate-limit (headers) and security headers would not need an Adapter.dispatch mixin.
- Optional core lifecycle hook (onSend/onError) that runs for every outgoing response (404, short-circuit, 422, 500 and the adapter-level 500) with request + final response, so cors/rate-limit/security-header plugins would not need an Adapter.dispatch mixin.
- Optional: core route lookup ignores routes registered with method 'all' for concrete verbs (reminist.find(method) only, Asterflow.ts:222). The cors preflight lookup mirrors this; if core adds an 'all' fallback, cors should use the same helper. Exposing a public `app.findRoute(method, path)` would avoid plugins reaching into `instance.reminist`.
- Optional: expose a public app.findRoute(method, path) helper (cors currently reaches into instance.reminist.find, mirroring handleRequest); if core ever adds an 'all' method fallback, cors should use the same helper.
- core AsterFlowInstance.listen (core/src/controllers/Asterflow.ts:211-214): the handler `plugins` context is built by flattening every plugin's config with Object.assign, so the generic config keys of cors (origin, methods, credentials, maxAge) can collide with other plugins in parallel development (auth, rate-limit). Proposal: namespace as `plugins[plugin.name]`, or add an option to keep config out of the shared context.
- core AsterFlowInstance.listen: plugin configs are flattened into the shared handler `plugins` context via Object.assign, so generic cors keys (origin, methods, credentials, maxAge) can collide with other plugins (auth, rate-limit). Proposal: namespace as plugins[plugin.name] or allow opting config out of the shared context.
- plugins/cors/package.json now lists @asterflow/adapter under dependencies (runtime import for the mixin target); the lockfile was intentionally not updated (no bun install) and should be refreshed by whoever owns bun.lock.
- plugins/cors/package.json: @asterflow/adapter must move from devDependencies to dependencies, because the CorsAdapter mixin imports the Adapter class at runtime. This is inside the plugin dir and allowed, but it changes the workspace manifest the lockfile tracks; bun install was intentionally not run, and the package is already symlinked in node_modules.

### Última rodada de revisão concluída: r4

#### review:cors:correctness-security:r4 — nota 10/10

I checked all 12 round-3 issues against the code, and every one is fixed. I also ran the scoped checks and probed edge cases.

Round-3 issues:
(1) Non-string Vary values: applyTo now coerces them with String(value) and skips null or undefined (CorsPolicy.ts:170,174).
(2) Null-body stripping now depends on the status, not on object identity: NULL_BODY_STATUS 204/205/304 (CorsResponse.ts:5,30-32). It is tested with an onSend plugin that swaps in a fresh 204 (test/cors.test.ts:386-388).
(3) The reason for wrapping dispatch instead of using onSend is documented in CorsAdapter.ts:12-15 and README.md:87.
(4) isPreflight is removed, and test-d/cors.test-d.ts:73 asserts it is absent. The README points to inspect().preflight (README.md:99).
(5) actualHeaders now uses precomputed frozen #anyActual and #actualExtras (CorsPolicy.ts:121-125,212-213).
(6) The public allowOrigin(request, logger?) no longer takes an origin argument; it delegates to a private #allowOrigin (CorsPolicy.ts:187-201). test-d:72 checks this.
(7) The README applyTo comment is corrected (README.md:100).
(8) An invalid route .cors() now fails listen(), for both maxAge -1 and credentials under '*' (test/cors.test.ts:131-136).
(9) Type tests check that .cors() keeps Props: toBe<typeof method> (test-d:53-55).
(10) Type tests now cover applyTo, preflightHeaders, warnings and readonly fields (test-d:58-85).
(11) Real servers on port 0 are tested for node, express, fastify and bun (test/cors-runtime.test.ts:40-76).
(12) The SAFELISTED_METHODS assertion is gone (grep finds no match).

Checks run:
- bun test --coverage test/cors*.test.ts: 82 pass, 0 fail, 413 expect() calls. The % Lines column is 100.00 for every file under plugins/cors/src (CorsAdapter, CorsPolicy, CorsResponse, CorsRuntime, corsExtension, index, types/cors).
- eslint on the plugin, tests and test-d: no output.
- tstyche test-d/cors.test-d.ts: 5/5 tests and 35 assertions pass.
- bun run typecheck: no cors errors.

Protocol and security review:
- The Fetch CORS protocol is followed.
- '*' combined with credentials throws (CorsPolicy.ts:98-100).
- With credentials, a '*' in methods or headers is reflected instead of sent as a wildcard, and a '*' in exposed headers is dropped (CorsPolicy.ts:280-294).
- Authorization is listed explicitly next to '*' in Access-Control-Allow-Headers (CorsPolicy.ts:292).
- Vary: Origin is sent on every actual response, including denied ones (CorsPolicy.ts:51,211). The preflight Vary also includes ACRM and ACRH (CorsPolicy.ts:117-120).
- A denied origin gets no 403 and no allowlist disclosure, and any Access-Control-* header the handler set is removed (CorsPolicy.ts:164-180). This blocks leaks of the kind described in OWASP WSTG-CLNT-07.
- Origin regexes have g and y stripped, and risky patterns trigger a warning (CorsPolicy.ts:317-355).
- Configured origins are serialized per RFC 6454, and an Origin request header that fails ORIGIN_SYNTAX gets no ACAO (CorsPolicy.ts:10,193).
- The matcher timeout timer is cleared in finally, so it does not leak (CorsPolicy.ts:257-259).
- Per-request state lives in WeakMaps (CorsRuntime.ts:478-480).

Edge-case probes (a temporary test file, deleted afterwards):
- ACRM values '', '__proto__', 'constructor' and 'x y' do not crash the route lookup, and a 204 comes back.
- A route-specific deny policy holds when the preflight's ACRM names that route's method (POST to /p is denied for https://a.test).
- 404 responses keep their ACAO and Vary headers.
- Malformed Origin values (comma lists, a trailing slash) are not reflected, even with origin: true.

I found nothing left to fix through this lens.


#### review:cors:architecture-dx:r4 — nota 9/10

I ran all the scoped checks. `bun test --coverage test/cors*.test.ts` passed 82 of 82, and every file under plugins/cors/src shows 100.00 in the % Lines column. eslint on the cors paths printed nothing. `bun run typecheck` reported no errors in cors paths. tstyche passed 5 tests and 35 assertions.

All 12 round-3 issues are fixed:
- Vary values are coerced and null/undefined are skipped (CorsPolicy.ts:170,174), with tests at cors.test.ts:245 and cors-policy.test.ts:343.
- Null-body stripping now depends only on the status (CorsResponse.ts:5,30), with an onSend swapper test at cors.test.ts:385.
- The reason for the dispatch mixin instead of onSend is documented (CorsAdapter.ts:12-15, README.md:87).
- `isPreflight` is removed and a test checks it stays gone (cors.test-d.ts:73).
- `#anyActual` and `#actualExtras` are precomputed (CorsPolicy.ts:121-125,212-213).
- `allowOrigin(request, logger?)` takes the origin from the request through a private `#allowOrigin` (CorsPolicy.ts:187-201).
- The README applyTo comment is fixed (README.md:100).
- An invalid route `.cors()` now makes listen() fail, and this is tested (cors.test.ts:131-135).
- The type test checks that `.cors()` keeps the Props (cors.test-d.ts:53-55).
- Public API type assertions and readonly checks are added (cors.test-d.ts:58-85).
- A real Runtime.Node dispatch test exists (cors-runtime.test.ts:29,76,86,103).
- The SAFELISTED_METHODS assertion is gone.

The code follows framework conventions:
- It uses the Plugin builder with config, mixin and on (index.ts:19-27).
- Route extensions follow the multipart pattern (corsExtension.ts:5, asterflow.d.ts:5-15).
- Mixins use `@Mixin.target`/`Mixin.of` with only decorated members (CorsAdapter.ts:18-27, CorsResponse.ts:24-33).
- Validation happens at register time, so errors surface in listen() (CorsRuntime.ts:43).
- The public API is class-based and identifiers are in English.

Two small public-API issues keep the score from 10. Both are the same kind of problem as round 3's `allowOrigin`:
- headers, actualHeaders and preflightHeaders still accept a caller-supplied `info` (CorsPolicy.ts:204,209,217).
- The logger type used in public signatures is not exported (CorsPolicy.ts:21).

One core request, which is not a deduction: the plugin strips bodies from every 204, 205 and 304 response in the app (CorsResponse.ts:27-32), which really belongs to core `serialize()`.

- [minor] `plugins/cors/src/controllers/CorsPolicy.ts:204` — The public `headers`, `actualHeaders` and `preflightHeaders` take `info: CorsRequestInfo = CorsPolicy.inspect(request)` as an exposed parameter. Round 3 removed the `origin` parameter from `allowOrigin` for exactly this reason: the plugin needs it, but it lets a caller pass data that does not belong to the request. `policy.headers(requestA, undefined, CorsPolicy.inspect(requestB))` computes ACAO from requestB's Origin while the matcher receives requestA (lines 210 and 218 read `info.headers.origin`, and `#match` gets `request`). The two methods are now inconsistent: `allowOrigin` is safe and these three are not.
  - **fix:** Make `CorsRequestInfo` carry its request (`readonly request: CorsRequest`, set in `inspect`). Change the public signatures to `headers(target: CorsRequest | CorsRequestInfo, logger?)`, and the same for `actualHeaders` and `preflightHeaders`. Resolve with `const info = 'preflight' in target ? target : CorsPolicy.inspect(target)` and pass `info.request` to the matcher. CorsRuntime.ts:64 and :84 then call `policy.headers(info, state.logger)`. Update the README (line 97) and cors.test-d.ts:63-66, and add a `not.toBeCallableWith(request, undefined, info)` assertion.
- [minor] `plugins/cors/src/controllers/CorsPolicy.ts:21` — `interface CorsErrorLogger` is not exported, yet it is the type of the `logger` parameter on the public `allowOrigin`, `headers`, `actualHeaders` and `preflightHeaders`. Users writing a custom middleware cannot name the type, and nothing ties it to the framework logger type.
  - **fix:** Either move it to types/cors.ts as `export type CorsLogger = Pick<PluginLogger, 'error'>` (from @asterflow/plugin) and use it in the signatures, or export the interface. Add a type test showing that `app.logger` and a plugin `logger` are assignable to it.
- [minor] `plugins/cors/src/controllers/CorsResponse.ts:27` — For any app that uses CORS, the plugin rewrites the body and Content-Type of every 204, 205 or 304 response, including ones that have nothing to do with CORS. This works around a core serialize() bug (an empty body is serialized as '' plus text/plain, which undici rejects). That is a framework concern living inside the CORS plugin. The workaround is documented (README.md:88), but it is not listed as a core request.
  - **fix:** Keep the mixin as the workaround, but list it in coreRequests: AsterResponse.serialize() should send a null body and no default Content-Type for null-body statuses (204, 205, 304). Once core ships that, remove CorsResponse and its mixin registration (index.ts:24).

#### review:cors:tests:r4 — nota 9/10

I ran every scoped check myself. `bun test --coverage test/cors*.test.ts` gives 82 pass and 0 fail, and every file under plugins/cors/src shows 100.00 in the % Lines column: CorsAdapter, CorsPolicy, CorsResponse, CorsRuntime, corsExtension, index and types/cors. The suite gave the same result on three repeated runs. `bunx eslint` on the cors paths exits 0. `bunx tstyche test-d/cors.test-d.ts` passes 5 tests with 35 assertions. `bun run typecheck` reports errors only in other agents' jwt files and none under cors paths.

All round-3 issues were really fixed:
- Non-string Vary values are now coerced: CorsPolicy.ts:170 and :174. Tests cover this at the unit level (cors-policy.test.ts:343-347) and through a real app (cors.test.ts:245-259, which asserts status 200 and 'Vary: 5, Origin').
- Null-body stripping now depends on the status, not on object identity (CorsResponse.ts:30). It is tested with an onSend plugin that swaps in a fresh 204 (cors.test.ts:385-403) and with a handler that returns 204 or 304 (cors.test.ts:405-418).
- The reason for the dispatch mixin over onSend is now documented in CorsAdapter.ts:12-16 and README.md:87.
- isPreflight was removed. CorsPolicy.ts has no such member, and test-d:73 checks that it is absent.
- The `'*'` and per-policy actual headers are precomputed and frozen (CorsPolicy.ts:121-125, 212). cors-policy.test.ts:124-137 asserts that they are frozen and that the same object is reused.
- allowOrigin no longer exposes the origin parameter: it is public at CorsPolicy.ts:187 and delegates to the private method at :192. test-d:72 confirms it.
- The README applyTo comment was fixed (README.md:100).
- Invalid route `.cors()` now fails listen(): cors.test.ts:131-136 covers both maxAge -1 and credentials with `'*'`.
- `.cors()` keeps the method's Props: test-d:53-55 uses toBe<typeof method>.
- The public policy API is covered by type tests: applyTo, preflightHeaders, warnings, readonly members and the readonly CorsHeaders (test-d:58-85).
- Real Node, Express, Fastify and Bun servers are now exercised. cors-runtime.test.ts:40-120 checks the preflight 204 with an empty body and no Content-Type, each header appearing once, Vary merging, a 404 and a denied origin.
- The SAFELISTED_METHODS absence assertion is gone.

The tests check behaviour, not just executed lines. They check exact header maps (for example cors.test.ts:281 and cors-policy.test.ts:320), log arguments and call counts (cors.test.ts:219-220 and 318-319), fake timers for the 5000 ms matcher timeout with a check that no timer is left behind (cors-policy.test.ts:187-205), throttling with a mocked Date.now (cors-policy.test.ts:237-262), and server cleanup in afterEach (cors-runtime.test.ts:21-23).

I probed one path that the README advertises but no test covers: when another plugin's onSend throws, the response becomes a 500. In my probe that 500 still carried ACAO '*' and Vary 'Origin', so the behaviour is correct. However, this case is the stated reason for choosing the dispatch mixin over onSend (README.md:87, CorsAdapter.ts:12-15), and no test protects it from regression. Together with two small test-hygiene nits, that keeps the score at 9 rather than 10.

- [minor] `test/cors.test.ts:524` — No test covers the scenario the README gives as the reason for the dispatch mixin over onSend (README.md:87, CorsAdapter.ts:12-15): another plugin's onSend throws, the core replaces the response with a fresh 500 and skips the remaining onSend hooks. The test at line 524 only covers an onRequest hook that throws. I probed the onSend case by hand: it currently returns 500 with ACAO '*' and Vary 'Origin', so it works. But if someone 'simplifies' CorsAdapter into an onSend hook, every existing test would still pass and that 500 would silently lose its CORS headers.
  - **fix:** Add a test next to line 524: `const bad = Plugin.create({ name: 'bad' }).on('onSend', () => { throw new Error('send failed') }); const app = await listen(makeApp({}, { after: [bad] })); const { status, header } = await call(app, '/hello', { headers: ORIGIN }); expect(status).toBe(500); expect(header['Access-Control-Allow-Origin']).toBe('*'); expect(header.Vary).toBe('Origin')`. Optionally add a preflight variant that expects the preflight Vary.
- [minor] `test/cors.test.ts:361` — `expect(() => new globalThis.Response(web?.body, { status: 204 })).not.toThrow()` is tautological. web.body was already asserted to be null on line 359, and Bun's Response accepts any body on a 204 anyway, as the comment on line 358 says. The assertion can never fail, so it guards nothing. The real undici guarantee is already covered by the Node, Express and Fastify server tests in cors-runtime.test.ts:86-101.
  - **fix:** Delete line 361, or replace it with a check that actually exercises undici: `expect(() => new (require('undici').Response)(web?.body, { status: 204 })).not.toThrow()`, but only if undici can be resolved without adding a dependency. Otherwise rely on cors-runtime.test.ts.
- [minor] `test-d/cors.test-d.ts:73` — `expect(CorsPolicy).type.not.toHaveProperty('isPreflight')` asserts that a removed member is absent. Round 3 flagged the same pattern for `'SAFELISTED_METHODS' in CorsPolicy`, and it was removed for that reason. It tests no public behaviour and would block a legitimate future addition without catching a real regression.
  - **fix:** Remove line 73. Line 70, `CorsPolicy.inspect(request).preflight` typed as boolean, already documents the supported way to detect a preflight.
