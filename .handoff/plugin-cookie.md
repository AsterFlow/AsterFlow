## STATUS: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16 (fase de testes extensivos, follow-up cookie + session).
- `bun test --coverage test/cookie*.test.ts`: 99 pass / 0 fail; todos os arquivos em plugins/cookie/src com 100.00% Lines (% Funcs: Parser 80, Serializer 87.5, State 83.33, Store 90, Validation 80; demais 100).
- `bun test --coverage test/session*.test.ts`: 46 pass / 0 fail; plugins/session/src 100.00% Lines.
- tstyche (cookie + session): 19 testes / 98 asserções OK. ESLint escopado limpo; typecheck sem erros nos paths.
- Suite completa `bun test test`: 1508 pass / 0 fail.
- coreRequests restantes: API pública para substituir/remover uma linha Set-Cookie específica (hoje `setCookieLine` usa o campo protected `headerLines`); estado por resposta (`response.locals`) para eliminar o WeakMap `CookieStore.#lines`.

## STATUS: FOLLOW-UP FIX r2 (cookie + session)

- r2: chave de escopo normaliza o path (ausente/vazio/relativo = default-path; `/` distinto); `getSetCookies` com Set; `CookieState.PLUGIN_NAME` compartilhado com `Plugin.create`; session lê o cookie via `request.getCookie` (cache do cookiePlugin) com fallback `CookieParser.parse`; teste standalone `appendCookie` + linha da sessão em ordem. 143 pass, 100% lines, eslint/typecheck/tstyche limpos.
- Dependência conhecida: `setCookieLine` usa o campo protected `headerLines` do AsterResponse (splice/push por identidade da tupla); o mapa de escopos por resposta ainda é WeakMap (`CookieStore.#lines`).

## STATUS anterior: FOLLOW-UP FIX r1 (cookie + session)

Data: 2026-11-16.
- Cookie: `CookieState.for(app)` público (via `app.plugin('cookie')`, ordem de registro indiferente; `CookieStore.bind` idempotente); `response.setCookieLine(name, line, scope)`; linhas via `headerLines`/appendHeader do core (sem `Mixin.around('serialize')`); caches por requisição em `request.locals.cookie`.
- Session: reusa signer e defaults do cookiePlugin (`secrets` opcional no tipo, SECRET_MISSING no listen sem nenhum); linha via `setCookieLine` quando o cookiePlugin está no app, senão `appendCookie`.
- `bun test --coverage test/cookie*.test.ts test/session*.test.ts`: 141 pass / 0 fail, 100.00% Lines em plugins/cookie/src e plugins/session/src. tstyche 19 testes / 98 asserções. eslint e typecheck limpos nos paths.

## STATUS anterior: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16 (fase de testes extensivos).

- `bun test --coverage test/cookie*.test.ts`: 93 pass / 0 fail; todos os arquivos em plugins/cookie/src com 100.00% Lines (% Funcs: Parser 80, Response 90.91, Serializer 87.5, State 75, Store 87.5, Validation 80; demais 100).
- tstyche test-d/cookie.test-d.ts: 11 testes, 64 asserções OK. ESLint escopado: limpo. Typecheck: sem erros nos paths do cookie.
- Suite completa `bun test test`: 870 pass / 0 fail.
- coreRequests pendentes (ver histórico abaixo): setCookie nativo com opções, múltiplos Set-Cookie por nome, estado de mixin por app (hoje via WeakMap), entre outros (6 no total).

---

# @asterflow/cookie — estado ao parar

Workflow de origem: `asterflow-plugins-dev` (run wf_1af13c25-21f).

### Design (fase de pesquisa)

**summary**

Design for @asterflow/cookie (plugins/cookie). Existing core: AsterResponse.setCookie(name, value) only stores context.cookies[name]=value. serialize() appends `${n}=${v}` as Set-Cookie with no attributes and no validation (packages/response/src/controllers/Response.ts:139-163). AsterRequest has no cookie support. The plugin adds:
(1) Three reusable classes with no framework dependency: CookieParser (RFC 6265 Cookie-header parsing, safe decode, null-prototype result), CookieSerializer (validated Set-Cookie strings with attributes and __Host-/__Secure-/SameSite=None/Partitioned rules) and CookieSigner (HMAC-SHA256 bound to the cookie name, secret rotation, timingSafeEqual). @asterflow/auth imports these.
(2) A mixin on AsterRequest (lazy cached `cookies` getter/setter, getCookie, getSignedCookie) and a mixin on AsterResponse (cookie, signedCookie, clearCookie). The response methods delegate to the existing setCookie. The attribute string goes inside the value, so the unchanged serialize() still emits a correct `name=value; Path=/; HttpOnly...` line (workaround, no core change).
(3) A route extension `.cookies(schema, { signed?: [...] })`. In onRequest it unsigns the listed cookies, runs safeParse with zod/tsh and short-circuits with 422 errorBody(422,'COOKIE_VALIDATION_FAILED',...,{issues}). It also types request.cookies as InferSchema<S>.
Per-app config (secrets, default attributes) reaches the mixins through a module WeakMap keyed by the app's compiled classes. beforeInitialize fills it after #applyMixins (core Asterflow.ts:105-115), so there is no per-request cost and every object the app creates sees the same signer. Six core improvements are listed as coreRequests (native setCookie options, multiple Set-Cookie per name, per-app mixin state, among others). Note from ai-memory global profile: the user forbids Claude co-author trailers in commits; it overrides the harness attribution reminder.

**publicApi**

Exports (plugins/cookie/src/index.ts):

```ts
export class CookieError extends Error {
  readonly code: CookieErrorCode // 'INVALID_NAME' | 'INVALID_VALUE' | 'INVALID_OPTION' | 'PREFIX_VIOLATION' | 'TOO_LARGE' | 'SECRET_MISSING' | 'INVALID_SECRET'
  constructor(message: string, code: CookieErrorCode)
}

export interface CookieOptions {
  maxAge?: number            // seconds, safe integer (<=0 expires)
  expires?: Date             // valid Date, year 1601..9999 -> toUTCString()
  domain?: string; path?: string
  secure?: boolean; httpOnly?: boolean; partitioned?: boolean
  sameSite?: 'strict' | 'lax' | 'none' | 'Strict' | 'Lax' | 'None' | boolean // true => Strict
  priority?: 'low' | 'medium' | 'high'
}

export interface CookieConfig {
  secrets?: string | readonly string[]   // [0] signs; all verify (rotation)
  defaults?: CookieOptions               // merged under per-call options (default { path: '/', httpOnly: true, sameSite: 'lax' })
}
export const DEFAULT_COOKIE_CONFIG: CookieConfig

export class CookieParser {
  static parse(header: string | undefined | null): Readonly<Record<string, string>> // null-proto, first wins
  static decode(value: string): string   // '%'-only decodeURIComponent, returns input on URIError
}

export class CookieSerializer {
  static readonly NAME: RegExp           // RFC 7230 token
  static readonly MAX_SIZE = 4096
  static serialize(name: string, value: string, options?: CookieOptions): string   // full 'name=value; Attr...'
  static attributes(name: string, options?: CookieOptions): string               // only '; Path=/; ...' (used by the response mixin)
  static encode(value: string): string   // encodeURIComponent
}

export interface UnsignResult { value: string; rotated: boolean } // rotated = verified by a non-primary secret
export class CookieSigner {
  constructor(secrets: string | readonly string[])   // throws CookieError SECRET_MISSING/INVALID_SECRET on [] or ''
  readonly secrets: readonly string[]
  sign(name: string, value: string): string          // `${value}.${base64url(HMAC-SHA256(secret, name + '=' + value))}`
  unsign(name: string, signed: string): UnsignResult | undefined
  verify(name: string, signed: string): string | undefined   // shorthand
}

export class CookieRequest  // @Mixin.target(AsterRequest): get cookies / set cookies, getCookie(name), getSignedCookie(name)
export class CookieResponse // @Mixin.target(AsterResponse): cookie(name, value, opts?), signedCookie(name, value, opts?), clearCookie(name, opts?)

export type InferCookieRequestFragment<S extends AnySchema> = { cookies: InferSchema<S> }
export const cookiePlugin = Plugin.create({ name: 'cookie' })
  .decorate('creator', 'Ashu11-A').decorate('version', pkg.version)
  .config<CookieConfig>(DEFAULT_COOKIE_CONFIG)
  .mixin(CookieRequest, CookieResponse)
  .on('beforeInitialize', ...).on('onRequest', ...)
export default cookiePlugin
```

Module augmentation (types/asterflow.d.ts, optional ambient like multipart):

```ts
declare module '@asterflow/request' { interface AsterRequest {
  cookies?: Readonly<Record<string, string>>
  getCookie?(name: string): string | undefined
  getSignedCookie?(name: string): string | undefined } }
declare module '@asterflow/response' { interface AsterResponse<RawResponder extends Responders = Responders, BodySchema extends BodyMap<RawResponder> = BodyMap<RawResponder>, StatusCode extends keyof BodySchema = keyof BodySchema, Context extends BaseContext = BaseContext> {
  cookie?(name: string, value: string, options?: CookieOptions): this
  signedCookie?(name: string, value: string, options?: CookieOptions): this
  clearCookie?(name: string, options?: Omit<CookieOptions, 'maxAge' | 'expires'>): this } }
// Type parameters must match the class exactly for declaration merging. If merging with the generic class is a problem, add only to the request side and expose CookieResponse statically.
declare module '@asterflow/router' {
  interface RouteExtensions { cookies?: { schema: AnySchema, signed: readonly string[] } }
  interface MethodClass<Props extends MethodProps = DefaultMethodProps> {
    cookies<const S extends AnySchema>(schema: S, options?: { signed?: readonly (keyof InferSchema<S> & string)[] }): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferCookieRequestFragment<S> }>> } }
```

Usage:

```ts
const app = new AsterFlow().use(cookiePlugin, { secrets: [process.env.NEW!, process.env.OLD!] })
app.controller(new Method({ path: '/me' })
  .cookies(z.object({ session: z.string().min(1), theme: z.enum(['dark','light']).optional() }), { signed: ['session'] })
  .handler(({ request, response }) => response.success({ s: request.cookies.session })))   // typed
// elsewhere
response.signedCookie('session', id, { secure: true, maxAge: 3600 }).clearCookie('old')
// auth plugin reuse (no plugin install needed):
const token = new CookieSigner(secrets).verify('session', CookieParser.parse(request.getHeaders().cookie).session ?? '')
```

**mechanism**

WHY MIXINS (not request.extend per request):
- The plugin README (packages/plugin/README.md, Mixins section) and the reference plugins/multipart/src/controllers/MultipartRequest.ts:12-45 add per-app helpers once via @Mixin.target(AsterRequest). Requests and responses are built from the app's effective classes: adapters call this.classes.get(Request) (packages/adapter/src/adapters/node.ts:11, bun.ts:12, express.ts:10, fastify.ts:11), and responses come from new (this.classes.get(AsterResponse))() (packages/adapter/src/controllers/Adapter.ts:32; core/src/controllers/Asterflow.ts:118). So mixin members exist on every request/response the app creates after listen().
- A `cookies` getter declared on the mixin class becomes a Mixin `add` operation with its accessor descriptor (packages/plugin/src/mixin/Mixin.ts:157-163 collects prototype descriptors; ClassRegistry.ts:146-151 defineProperty). An `add` throws if the name exists anywhere on the prototype chain (`op.property in proto`, ClassRegistry.ts:147). The names cookies, getCookie and getSignedCookie (request) and cookie, signedCookie and clearCookie (response) do not exist in core. Coordinate with the auth agent: auth must NOT add request.cookies.
- Lazy and cached: the getter parses this.getHeaders().cookie once (getHeaders rebuilds the object on each call: packages/request/src/utils/headers.ts:4-8, bun.ts:48-55). It then does Object.defineProperty(this, 'cookies', { value, writable: true, configurable: true, enumerable: true }) on the instance, so later reads are plain property reads.
- The mixin MUST also define a setter. Request.extend uses Object.assign (packages/request/src/controllers/Request.ts:24-26). Assigning to an accessor property that has only a getter throws a TypeError in strict mode (ES modules). The setter defines an own data property, which keeps request.extend({ cookies }) working, including for other plugins.

PER-APP CONFIG REACHING MIXINS:
- Mixins are static per Plugin.create and have no plugin context (Plugin.mixin, packages/plugin/src/controllers/Plugin.ts:82-85; registered in core use(), Asterflow.ts:86).
- listen() runs #applyMixins (lock + compile, Asterflow.ts:106 then 93-102), then the resolvers, then beforeInitialize(app, context, logger) (Asterflow.ts:113,150).
- #compile creates a fresh subclass per registry when mixins apply (ClassRegistry.ts:94). Because this plugin always mixes into both AsterRequest and AsterResponse, app.classes.get(AsterRequest) and app.classes.get(AsterResponse) are unique to that app.
- beforeInitialize therefore stores one ResolvedCookieState { signer?: CookieSigner, defaults: CookieOptions } in a module WeakMap under both compiled constructors. Mixin methods look it up with CookieState.of(this), keyed on this.constructor. This costs nothing per request and covers responses created outside the plugin's onRequest (error paths, other plugins' hooks that run earlier).
- Fallback when no state is found (an object not created by the app): parsing still works, while signing or verifying throws CookieError('SECRET_MISSING').
- beforeInitialize also validates the secrets eagerly, so misconfiguration fails at listen() rather than on the first request. It logs logger.warn when a secret is shorter than 32 bytes.

RESPONSE HELPERS (workaround for the limited setCookie):
- setCookie(name, value) only does context.cookies[name] = value (Response.ts:139-157), and serialize() emits headers.append('Set-Cookie', `${n}=${v}`) (Response.ts:163). toServerResponse keeps every Set-Cookie (Response.ts:184-186).
- cookie(name, value, opts) therefore validates the name, merges state.defaults with opts, and calls this.setCookie(name, CookieSerializer.encode(value) + CookieSerializer.attributes(name, merged)). The result is a correct `name=value; Path=/; HttpOnly; SameSite=Lax` line without touching core, and the typed context.cookies keeps working.
- signedCookie(name, value, opts) calls cookie(name, signer.sign(name, value), opts).
- clearCookie(name, opts) emits value '' with Expires=Thu, 01 Jan 1970 00:00:00 GMT and Max-Age=0, keeping the caller's path and domain (they must match the original cookie).
- An around/overwrite of setCookie is deliberately avoided. Mixin.around types its args from the existing two-parameter signature (Mixin.ts:95-101, ArgsOf), and changing a core method's semantics would collide with other plugins. This is listed as a core request.

ROUTE-LEVEL SCHEMA (pattern from plugins/multipart/src/controllers/multipartExtension.ts:6-8 and types/asterflow.d.ts:29-41):
- Runtime: MethodClass.prototype.cookies = function (schema, options) { return this.extend({ cookies: { schema, signed: options?.signed ?? [] } }) }. Method.extend uses Object.assign on extensions (packages/router/src/controllers/Method.ts:70-75).
- Types: in RouteExtensions and MethodClass, requestExt gains { cookies: InferSchema<S> }. ExtendedRequest omits the ambient key (packages/router/src/types/method.ts:95-98), so the handler sees the typed shape.
- onRequest({ request, response, router, logger }) reads router?.route.extensions.cookies. Without it, the hook returns at once: parsing stays lazy, and unmatched routes give a 404 (Asterflow.ts:119-130).
- With it, the hook builds the input: a copy of request.cookies, where each name in `signed` is replaced by signer.verify(name, raw). An invalid signature deletes the key and logs at debug level.
- It then runs schema.safeParse(input). On failure it returns response.validationError(errorBody(422, 'COOKIE_VALIDATION_FAILED', 'Invalid cookies', { issues })), parsing issues the same way core does (Asterflow.ts:198-206). A returned AsterResponse short-circuits (Asterflow.ts:125-126).
- On success it assigns request.cookies = 'data' in parsed ? parsed.data : parsed.value, through the setter (zod `data` versus tsh `value`, as in Asterflow.ts:209).
- If `signed` is non-empty and no signer is configured, the hook returns an internalServerError errorBody(500, 'COOKIE_SECRET_MISSING', ...) and logs logger.error.

onResponse is not used: it only runs after a successful handler (Asterflow.ts:133-138).

**specNotes**

Sources:
- RFC 6265: https://www.rfc-editor.org/rfc/rfc6265
- RFC 6265bis draft: https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis
- Reference implementation jshttp/cookie: https://github.com/jshttp/cookie/blob/master/src/index.ts
- CHIPS Partitioned: https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/Privacy_sandbox/Partitioned_cookies
- Node timingSafeEqual: https://nodejs.org/api/crypto.html#cryptotimingsafeequala-b
- OWASP Session Management Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
- Node joins duplicate Cookie headers with '; ': https://nodejs.org/api/http.html#messageheaders

Parsing (server side, RFC 6265 §4.2.1, §5.2; bis §4.2.1):
- cookie-string = cookie-pair *("; " cookie-pair). Split on ';' only.
- Each pair splits at the first '='. A segment without '=' is skipped (jshttp behaviour).
- Trim SP/HTAB around the name and value.
- Skip an empty name.
- The first occurrence of a duplicate name wins. Servers SHOULD NOT rely on order (bis §4.2.2).
- Do not strip DQUOTEs. bis §4.1.1 says quotes are part of the value; jshttp keeps them too.
- Decode only when the value contains '%', with decodeURIComponent inside try/catch. On URIError keep the raw value.
- Return an Object.create(null) result to avoid prototype pollution: `__proto__=x` and `constructor=x` must be plain own keys.
- Servers MUST tolerate multiple Cookie headers (bis §4.2.1). Node already joins them with '; '. Fetch Headers (Bun) join with ', ', which the parser cannot safely split because legacy values may contain commas. Document this and list it as a core request.

Serialization (RFC 6265 §4.1.1; bis §4.1):
- cookie-name = token (RFC 7230 tchar). Regex: /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/. Servers MUST NOT produce nameless cookies.
- The value must be cookie-octets (no CTL, whitespace, DQUOTE, comma, semicolon or backslash). Always encodeURIComponent: its output contains only A-Z a-z 0-9 - _ . ! ~ * ' ( ) and %, all of which are cookie-octets. Signature base64url and '.' are safe.
- Reject when name + value is longer than 4096 octets (bis §5.6 step 5, the UA ignores such cookies). Use CookieError 'TOO_LARGE'.
- Max-Age is an integer in seconds (Number.isSafeInteger). Values <= 0 expire. It takes precedence over Expires.
- Expires must be a valid Date in years 1601-9999, emitted as IMF-fixdate via toUTCString().
- Domain must match /^\.?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.
- Path must match /^[ -:=-~]*$/ (no ';' and no CTL).
- Domain and Path values are limited to 1024 octets (bis §5.6, the UA ignores longer ones).
- SameSite is Strict, Lax or None (case-insensitive). SameSite=None requires Secure (bis §5.7 step 19), else throw 'INVALID_OPTION'.
- Partitioned requires Secure (CHIPS).
- Priority (low, medium, high) is a Chrome extension attribute, optional.
- Prefixes (bis §4.1.3): `__Secure-` requires Secure. `__Host-` requires Secure, Path=/ and no Domain. Otherwise throw 'PREFIX_VIOLATION'. Checking the name case-sensitively is enough for a server.
- Attribute order follows jshttp: Max-Age; Domain; Path; Expires; HttpOnly; Secure; Partitioned; Priority; SameSite.
- Servers MUST NOT send two Set-Cookie headers with the same name in one response (bis §4.1.1). The keyed context.cookies Record already enforces last-write-wins.

Signing (OWASP: integrity of client-held state):
- Use HMAC-SHA256 via node:crypto createHmac (synchronous, available in Node 20+ and Bun, so the lazy getter can stay synchronous).
- The MAC covers `${name}=${value}`. Binding the name prevents moving a signed value into another cookie, which plain cookie-signature does not prevent.
- Format: `value.base64url(mac)`, 43 characters with no padding. Split at the last '.'.
- Verify against every secret in order: [0] signs and the rest only verify, which is the rotation scheme. Compare equal-length Buffers with crypto.timingSafeEqual after a length check, because timingSafeEqual throws on a length mismatch.
- Report rotated=true when a non-primary secret matched, so callers can re-issue the cookie.
- Never log secrets or cookie values.

Error body:
- Use errorBody(status, code, message, details?) (packages/response/src/utils/errorBody.ts). Label 422 = 'VALIDATION_ERROR' (packages/response/src/types/error.ts:25), matching how core reports body validation (Asterflow.ts:206).

**edgeCases**

- No Cookie header / empty string / header shorter than 2 chars -> {} (null-prototype)
- 'a=1; a=2' -> a='1' (first wins); 'a; b=2' -> only b; '=x; b=2' -> b only (empty name skipped); ' a = 1 ' -> a='1' (SP/HTAB trimmed)
- 'a=%E0%A4%A' malformed percent -> raw value kept (no throw); 'a=hello%20world' -> 'hello world'; value without % is not decoded
- '__proto__=x; constructor=y' -> own keys, Object.prototype untouched, result has no prototype
- Quoted value 'a="b"' kept with quotes (RFC 6265bis 4.1.1)
- Comma-joined multi-header from Fetch Headers ('a=1, b=2') -> a='1, b=2' (documented limitation, core request)
- Signed: missing '.', empty signature, wrong length signature (timingSafeEqual length guard), tampered value, signature valid for another cookie name (name binding), valid with old secret -> rotated:true, valid with primary -> rotated:false, value containing '.' (lastIndexOf split)
- CookieSigner with [] / '' / [''] -> CookieError INVALID_SECRET/SECRET_MISSING; string secret normalised to [secret]
- Serializer: invalid name (space, ';', '=', empty, non-ASCII) -> INVALID_NAME; maxAge 1.5/NaN/Infinity -> INVALID_OPTION; maxAge 0 and negative accepted (expire); invalid Date / year < 1601 -> INVALID_OPTION; bad domain/path chars or > 1024 -> INVALID_OPTION; sameSite 'none' without secure -> INVALID_OPTION; sameSite true -> Strict; unknown sameSite/priority -> INVALID_OPTION; partitioned without secure -> INVALID_OPTION; name+value > 4096 -> TOO_LARGE
- __Secure- without secure; __Host- with domain, with path != '/', without secure -> PREFIX_VIOLATION; valid __Host- passes
- Value with unicode/';'/space/quote is percent-encoded and round-trips through CookieParser
- response.cookie merges plugin defaults under per-call options (per-call wins, e.g. httpOnly:false overrides default true)
- Same name set twice in one response -> last wins, single Set-Cookie (Record semantics); clearCookie after cookie on same name replaces it
- signedCookie / getSignedCookie without configured secrets -> CookieError SECRET_MISSING; request/response objects not created by an app (no state) still parse unsigned cookies
- request.cookies getter caches: getHeaders called once across repeated reads; request.extend({ cookies }) / assignment works thanks to setter (no TypeError on getter-only accessor)
- Route .cookies(schema) on non-matched route: hook no-op (404 path); route without extension: hook no-op and parsing stays lazy
- Route schema failure -> 422 COOKIE_VALIDATION_FAILED with issues; zod issues JSON parse fallback (non-JSON error string) -> { message }
- Route signed list with tampered cookie -> key removed before validation -> required field fails 422; signed list but no secrets -> 500 COOKIE_SECRET_MISSING
- tsh AbstractShape schema (parsed.value) and zod (parsed.data) both supported; transform/default applied values reach handler
- Two apps with different secrets in the same process: each app's compiled classes map to its own state (WeakMap per compiled constructor)
- Auth plugin running its onRequest before cookie plugin: CookieParser/CookieSigner static use works independently of hook order

**testPlan**

- test/cookie.test.ts - CookieParser.parse: every parsing edge case listed (undefined, '', 'a', duplicates, no '=', empty name, whitespace/HTAB, quotes, %-decode success, malformed % fallback, no-% fast path, __proto__/constructor own keys + Object.getPrototypeOf(result) === null). CookieParser.decode directly for success/failure.
- test/cookie.test.ts - CookieSerializer.serialize: exact output strings for each attribute and the full attribute order; sameSite true/'lax'/'None'; priority; partitioned+secure; maxAge 0 and -1; expires toUTCString; encode round-trip (serialize then parse yields original unicode/';' value); every throw path asserted with toThrow + error.code (instanceof CookieError, name 'CookieError').
- test/cookie.test.ts - CookieSigner: sign format regex /^v\.[A-Za-z0-9_-]{43}$/; deterministic for same secret; unsign valid -> {value, rotated:false}; old secret -> rotated:true; tampered value/sig, missing dot, short sig, other-name binding -> undefined; value with dots; verify shorthand; constructor errors for [], '', ['']; string secret accepted; spyOn(crypto, 'timingSafeEqual') optional to prove constant-time compare used.
- test/cookie-plugin.test.ts - app harness copied from test/mixin.test.ts:145-167: new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) }).use(cookiePlugin, { secrets: ['s1','s0'] }).controller(...); await Reflect.apply(app.listen, app, [{}]); build request with new (app.classes.get(Request))(raw, { getHeaders: () => ({ cookie }), ... }); dispatch via app.driver.dispatch(request, r => r); assert r.toResponse().headers.getSetCookie().
- Request mixin: request.cookies parsed lazily (getHeaders spy called once across 3 reads); getCookie hit/miss; getSignedCookie valid/tampered/missing; assignment request.cookies = {...} and request.extend({ cookies }) work; object without app state still parses but getSignedCookie throws SECRET_MISSING.
- Response mixin through a handler: response.cookie('a','b c') -> Set-Cookie 'a=b%20c; Path=/; HttpOnly; SameSite=Lax' (defaults); per-call override; signedCookie output verifiable with new CookieSigner(['s1']).verify; clearCookie emits Max-Age=0 + epoch Expires keeping path/domain; multiple distinct cookies -> multiple Set-Cookie entries (getSetCookie length); toServerResponse path with a fake ServerResponse capturing writeHead headers['set-cookie'] array.
- Route extension: .cookies(z.object({ session: z.string(), n: z.coerce.number() }), { signed: ['session'] }) - valid signed cookie -> handler sees typed/coerced values (n is number); tampered -> 422 body { error:'VALIDATION_ERROR', code:'COOKIE_VALIDATION_FAILED' } and handler not called; missing secrets app -> 500 COOKIE_SECRET_MISSING; unmatched path -> 404 ROUTE_NOT_FOUND unaffected; route without extension -> hook returns undefined; schema whose safeParse error is not JSON (custom fake schema object returning { success:false, error:'x' }) -> details.issues = { message: 'x' }; tsh-like fake { safeParse: () => ({ success: true, value }) } covers the 'value' branch.
- Plugin lifecycle: beforeInitialize with invalid secrets ('' ) rejects listen() with CookieError; short secret logs warn (spyOn plugin logger / app.logger.child) ; no secrets config -> listen ok; two apps with different secrets isolate state; MethodClass.prototype.cookies stores extensions.cookies { schema, signed: [] } default.
- Coverage gate: bun test --coverage test/cookie*.test.ts -> every plugins/cookie/src/**/*.ts row 100.00 % Lines (types/inferRequest.ts and asterflow.d.ts may have no row; DEFAULT_COOKIE_CONFIG lives in a runtime file covered by import).
- test-d/cookie.test-d.ts (tstyche, import from '@asterflow/cookie' resolved by tsconfig paths ./plugins/*/src/index.ts): CookieParser.parse returns Readonly<Record<string,string>>; CookieSigner.unsign returns UnsignResult | undefined; CookieSerializer.serialize rejects sameSite 'foo' (toRaiseError); route .cookies(z.object({ a: z.string(), n: z.number().optional() })).handler(({ request }) => { expect(request.cookies).type.toBe<{ a: string; n?: number | undefined }>() }); route without .cookies -> request.cookies is Readonly<Record<string,string>> | undefined; signed option only accepts schema keys (toRaiseError for 'zzz'); response.cookie?.(...) returns this-typed AsterResponse; cookiePlugin config argument accepts { secrets: string[] } and rejects { secrets: 1 }.
- Lint/typecheck gates: bunx eslint plugins/cookie test/cookie*.test.ts test-d/cookie.test-d.ts; bun run typecheck filtered to plugins/cookie|test/cookie|test-d/cookie; bunx tstyche test-d/cookie.test-d.ts.

### Último relatório de implementação/correção

Round 4: fixed all 8 issues.

1. Negative maxAge: the Max-Age attribute is now `Math.max(0, Math.min(maxAge, MAX_AGE))`, so `serialize('a','b',{maxAge:-5})` gives 'a=b; Max-Age=0'. Two older assertions expected the verbatim negative value, which was the behaviour the issue asked to change, so I updated them: cookie.test.ts 'maxAge zero and negative...' (-1 -> 0) and cookie-plugin.test.ts signedCookie defaults ('Max-Age=-5' -> 'Max-Age=0;').
2. `unsign` returns undefined when `signed` is not a string. Tested with 123, null, undefined, ['a.b'] and {}; `verify` is checked too.
3. `sign` throws INVALID_VALUE when `value` is not a string. Tested with 123, null, undefined and {}.
4. `#stamp` now checks the raw time is in the future and then rounds up with Math.ceil (still capped at now + MAX_AGE). The JSDoc in types/cookie.ts now says 'arredondado para cima'. New tests run at NOW with NOW % 1000 === 0 and an assertion that checks it. Offsets of +1, +300 and +999 ms all give expiresAt = NOW+1000, and NOW+89_001 rounds to NOW+90_000. Two existing tests encoded the old floor and had to change: 'new Date(NOW + 999)' is no longer an invalid case, and NOW+90_999 is no longer expected to round down.
5. CookieState is now read-only: `of`, `signer`, `requireSigner`. The WeakMap and `install` moved to the internal CookieStore, which index.ts does not export. `of` delegates to `CookieStore.state`. `CookieStore.install` also throws the new CookieErrorCode 'STATE_BOUND' if any prototype already has a state, so even an internal second call cannot take over an app. index.ts uses `CookieStore.install`, and the README line was updated. New test: 'install' is not in CookieState, 'CookieStore' is not in the module exports, and a second install on an app's prototype after listen() throws STATE_BOUND while the state stays the same. The existing install test now imports CookieStore from its source path.
6. Domain length guard: added an invalid case of 17 x 63-char labels (1087 chars) that passes the regex, plus a positive case of exactly 1024 chars ('.' + 16 x 63-char labels joined) that serializes.
7. PATH: added the invalid cases '/a<b', '/a\x7fb' and '/ção', and a positive case: '/a=b:~' gives 'a=v; Path=/a=b:~'.
8. Parser trim: 'a= x ; b=\vy' keeps the NBSP and the \v.

Checks:
- `bun test --coverage test/cookie*.test.ts`: 93 pass, 0 fail. Every plugins/cookie/src file shows 100.00 % Lines. The first column below 100 is % Funcs.
- eslint exit 0.
- tstyche: 11 tests, 64 assertions pass.
- `bun run typecheck`: no errors in cookie paths. The only errors are in test/core-runtime-fixes.test.ts and test/openapi.test.ts, which belong to other agents.

### Pedidos de mudança no core (deduplicados, follow-up 2026-11-16)

Atendidos pelo core (round 1/2) e já adotados:
- [DONE] Linhas Set-Cookie cruas / várias por nome: `response.appendHeader`/`appendCookie` (Response.ts:271-278). O plugin não envolve mais o `serialize()` privado.
- [DONE] Estado por requisição: `request.locals` (cache do header e dos unsign em `request.locals.cookie`; WeakMaps removidos).
- [DONE] Contexto de plugin por app: `app.plugin(name)` — usado por `CookieState.for(app)`.
- [OBSOLETO] Tornar `serialize()` protected / ponto de extensão: não é mais usado.

Ainda abertos:
- AsterRequest: valores de header com duplicatas preservadas (getHeader(name): string[] ou Cookie cru) e cache de getHeaders(); Fetch/Bun junta `Cookie` duplicado com ', ' (RFC 6265bis §4.2.1).
- AsterResponse.setCookie(name, value, options?): serialização/validação nativa de atributos, chaveada por (name, domain, path).
- Response: `response.locals` por resposta (para mover `CookieStore.#lines`, hoje WeakMap).
- Response: `replaceHeaderLine(old, next)`/`removeHeaderLine(entry)` públicos, ou `appendHeader` devolvendo um handle removível (hoje o plugin faz splice/push no `headerLines` protected).
- Plugin: lookup tipado `app.plugin(pluginInstance)` devolvendo o config do plugin (hoje `CookieState.for` usa `plugin(name)` + guarda de forma `#isConfig`).
- Core: `app.plugin(name)` tipado por nome (ex.: registry de nomes de plugin) para `CookieState.for` dispensar o cast `as CookieConfig`.
- Plugin/Mixin API: contexto do plugin dentro dos mixins (o estado ainda é associado aos prototypes compilados).
- Validação: exportar a conversão de issues do runHandler como classe estática (ValidationIssues.from).
- Mixin.around/ArgsOf: tipagem para assinaturas estendidas.
- Convenção cross-plugin (não é core): RouteExtensions.cookies = { schema, signed } para o openapi.
- Plugin: tipar dependências entre plugins (ex.: `secrets` opcional no session só quando o cookiePlugin está registrado).

### Última rodada de revisão concluída: r4

#### review:cookie:correctness-security:r4 — nota 9/10

All 11 round-3 issues are fixed and covered by tests. (1) The name/MAC ambiguity is closed: CookieSigner.ts:76 and :86 validate names with CookieSerializer.NAME, and the collision test is at test/cookie.test.ts:362-366. (2) and (6) The signed lifetime is capped: CookieSigner.ts:125 and :129 clamp to MAX_AGE, :104 rejects non-finite Dates, and test/cookie.test.ts:434 covers MAX_SAFE_INTEGER, 1e12, 10 years and year 9999. (3) domain now has a type guard at CookieSerializer.ts:73, tested at test/cookie.test.ts:237. (4) CookieResponse.ts:2 and :82 use the core OutgoingResponse type. (5) Keys are KeyObjects built once in CookieSigner.ts:49-52. (7) A single-HMAC spy test is at test/cookie-plugin.test.ts:483. (8) SECRET_MISSING with no cookie present is tested at test/cookie-plugin.test.ts:234-236. (9) The issue path and code are pinned at test/cookie-plugin.test.ts:467. (10) Type tests now cover the ambient optional members and the public types at test-d/cookie.test-d.ts:117-131. (11) The deep-chain and null-prototype cases are at test/cookie-plugin.test.ts:122-126.

Scoped checks: `bun test --coverage test/cookie*.test.ts` gives 91 pass and 0 fail, and every plugins/cookie/src file shows 100.00 % Lines. eslint is clean. The typecheck shows no cookie errors. tstyche passes 11 tests with 64 assertions.

On security, the design holds. The HMAC-SHA256 MAC covers the name. The expiring format uses a separate derived key (CookieSigner.ts:51), so the two formats cannot be confused. Comparison is constant-time after a length check (:91, :137). Secrets are redacted from JSON and inspect output (:66-73). Cookie values never reach the 422 body or the logs (CookieValidation.ts, index.ts:71). Prefixes follow 6265bis §4.1.3 (CookieSerializer.ts:124-135), the 400-day cap follows §4.1.2.1-2, and the 4096-byte size limit follows §5.6. Unknown routes skip the hook (index.ts:48-50).

Probes still found three small direct-API conformance and robustness gaps:
- `serialize('a','b',{maxAge:-5})` emits `Max-Age=-5`.
- `unsign('a', 123)` throws a TypeError instead of returning undefined.
- `sign('a', 123)` silently coerces the number into the signed value.

None of these is reachable through the plugin path, so the score is not 10.

- [minor] `plugins/cookie/src/controllers/CookieSerializer.ts:70` — A negative maxAge is emitted verbatim. Probe: `serialize('a','b',{maxAge:-5})` returns 'a=b; Max-Age=-5'. The grammar in RFC 6265 §4.1.1 is `max-age-av = "Max-Age=" non-zero-digit *DIGIT`, and servers SHOULD NOT send non-conforming Set-Cookie. User agents do treat <=0 as immediate expiry (§5.2.2), so the effect is the same, but the header is out of grammar. The docs (types/cookie.ts:16) say '<= 0 expira o cookie', so normalising to 0 matches the documented intent; Max-Age=0 is the de-facto form used by clearCookie.
  - **fix:** Use `out += `; Max-Age=${Math.max(0, Math.min(options.maxAge, CookieSerializer.MAX_AGE))}``. Add `expect(CookieSerializer.serialize('a','b',{maxAge:-5})).toBe('a=b; Max-Age=0')` to test/cookie.test.ts next to the existing Max-Age cases (around line 147).
- [minor] `plugins/cookie/src/controllers/CookieSigner.ts:87` — `unsign` validates `name` but not `signed`. Probe: `signer.unsign('a', 123 as any)` throws `TypeError: signed.lastIndexOf is not a function`. The documented contract (:84) is 'undefined caso contrário'. CookieSigner is the public class that @asterflow/auth will call directly with tokens it pulls from headers or JSON bodies. Input that is not a string (null, or an array from a duplicated query param) would therefore become a 500 instead of a verification failure.
  - **fix:** Change line 86 to `if (!CookieSigner.#validName(name) || typeof signed !== 'string') return undefined`. Add `for (const bad of [123, null, undefined, ['a.b']]) expect(signer.unsign('a', bad as never)).toBeUndefined()` to the unsign tests in test/cookie.test.ts.
- [minor] `plugins/cookie/src/controllers/CookieSigner.ts:79` — `sign` does not check that `value` is a string. Probe: `signer.sign('a', 123 as any)` returns '123.<mac>', and an object would sign '[object Object]'. CookieSerializer.encode rejects such values with INVALID_VALUE (CookieSerializer.ts:111), and `name` is validated on the line above, so the direct signer API is inconsistent. A JS caller (for example auth signing an id taken from a DB row) gets a valid MAC over a coerced string and never sees an error.
  - **fix:** After the name check, add `if (typeof value !== 'string') throw new CookieError('Cookie value must be a string', 'INVALID_VALUE')`. Add `expect(codeOf(() => signer.sign('a', 123 as never))).toBe('INVALID_VALUE')` to test/cookie.test.ts beside the INVALID_NAME sign test (around line 364).

#### review:cookie:architecture-dx:r4 — nota 9/10

I checked every issue from round 3 and all of them are fixed.
- Name validation in sign/unsign: CookieSigner.ts:76, :86 and :140-142. The collision test is at test/cookie.test.ts:362-366.
- The signed lifetime is capped at MAX_AGE for both maxAge and expiresAt (CookieSigner.ts:125 and :129). unsign rejects a non-finite Date (:104). Tests: cookie.test.ts:434.
- The domain type guard is at CookieSerializer.ts:73, tested at cookie.test.ts:237.
- OutgoingResponse is now imported from @asterflow/response (CookieResponse.ts:2 and :83).
- Both keys are built once with createSecretKey as KeyObject (CookieSigner.ts:49-52).
- The test that unsign runs once per request uses a spy and asserts one call (cookie-plugin.test.ts:483-486).
- SECRET_MISSING is thrown even with no cookie present (cookie-plugin.test.ts:234-236).
- The exact issue path and code are pinned (cookie-plugin.test.ts:467).
- The ambient optional members and the CookieSignOptions/CookieSameSite/CookiePriority types are covered (test-d/cookie.test-d.ts:117-131).
- The subclass and null-prototype walk is tested (cookie-plugin.test.ts:122-126).

Checks I ran:
- `bun run typecheck`: no errors in cookie paths. The only error is in test/jwt.test.ts, which belongs to another agent.
- eslint: clean (exit 0).
- `bun test --coverage test/cookie*.test.ts`: 91 pass, 0 fail.
- tstyche: 11 tests and 64 assertions pass.

Coverage needs a note (corrected in fix round 1). `bun test --coverage test/cookie*.test.ts` shows 100.00 in % Lines for every file under plugins/cookie/src. Only the % Funcs column is below 100 (CookieParser 80, CookieState 75, plus CookieSerializer/CookieStore/CookieValidation/CookieResponse). Every declared method in CookieParser (parse, decode, #unquote, #trim) and CookieState (of, signer, requireSigner) is called by the tests. The missing function is a synthetic entry that Bun/JSC counts once per class (n methods report n/(n+1)). Instantiating the classes in a probe test did not change the numbers, so it is not the implicit constructor and there is no dead code to remove.

Framework conventions are followed:
- The plugin is built with Plugin.create/config/mixin/on (index.ts:27-82).
- The per-app mixins use @Mixin.target with Mixin.of (CookieRequest.ts:20, CookieResponse.ts:25), plus @Mixin.around('serialize') (CookieResponse.ts:81), the same pattern helmet uses.
- The route extension follows the multipart pattern (cookieExtension.ts:5, asterflow.d.ts:47-59).
- Errors use errorBody (index.ts:59 and :78).
- The public API is class based throughout, and the README is thorough and follows repo conventions (`bun install` like the other plugins).

Two small issues remain, listed below.

The first is a real probe result. `sign('a','v',{ expiresAt: new Date(Date.now()+300) })` threw INVALID_OPTION in 1,422,340 of 2,017,828 calls over a 1.5 s loop. The cause is the floor at CookieSigner.ts:123, applied before the future check at :124. A real future Date is rejected with the message 'must be a valid future Date'. If a hand-built UnsignResult is passed to resignCookie, its check at CookieResponse.ts:58 passes and sign then throws, which makes the request fail with a 500.

The second is that CookieState.install is exported publicly and only marked @internal (CookieState.ts:27-29). No tsconfig sets stripInternal, so it ships in the public .d.ts. Any code can call it and replace an app's signer.

- [minor] `plugins/cookie/src/controllers/CookieSigner.ts:123` — `#stamp` floors `expiresAt` to whole seconds before the future check at line 124 (`stamp * 1000 > Date.now()`). A Date less than 1 s in the future that falls in the current second is therefore rejected with INVALID_OPTION 'expiresAt must be a valid future Date'. In a 1.5 s loop, `sign('a','v',{ expiresAt: new Date(Date.now()+300) })` threw 1,422,340 times out of 2,017,828 calls. The same happens with a user-built UnsignResult passed to `response.resignCookie`: the `<= Date.now()` guard at CookieResponse.ts:58 passes, `sign` then throws, and the request fails with a 500. Results that come from `unsign` are already whole seconds, so the plugin path is unaffected.
  - **fix:** Validate the raw time first, then round up: `const time = expiresAt instanceof Date ? expiresAt.getTime() : NaN; if (!(time > Date.now())) throw ...; return Math.min(Math.ceil(time / 1000), now + CookieSerializer.MAX_AGE)`. Then fix the JSDoc in types/cookie.ts:50-51, which says 'arredondado para baixo'. Add a test that runs under setSystemTime(NOW) with NOW % 1000 === 0: sign with `expiresAt: new Date(NOW + 300)` and assert that `unsign(...).expiresAt` equals `new Date(NOW + 1000)`.
- [minor] `plugins/cookie/src/controllers/CookieState.ts:29` — The comment marks `CookieState.install` as `@internal`, but index.ts:22 exports the class with `export *` and no tsconfig enables `stripInternal`. `install` is therefore part of the published typings and callable at runtime. Any code can call `CookieState.install({ secrets: 'x' }, AsterRequest.prototype-of-app, ...)` and silently replace the app's signer and defaults. The README (line 123) calls the read-only surface the public API, but nothing enforces that.
  - **fix:** Keep the writable part out of the exported class. One option is to move `install` and the WeakMap into the internal, unexported CookieStore. The other is a small unexported `CookieStateRegistry` class used by index.ts, with `CookieState` keeping only `of`, `signer` and `requireSigner`. In either case, make the state immutable from outside the package. Alternatively, have `install` throw if a prototype already has a state, so a second call cannot hijack an app. Add a test asserting that a second install on the same prototype is rejected, or that the method is not exported.

#### review:cookie:tests:r4 — nota 9/10

I ran every scoped check and none of them fails. `bun test --coverage test/cookie*.test.ts` passes 91 tests with 0 failures, and every file under plugins/cookie/src shows 100.00 in the % Lines column. `bunx tstyche test-d/cookie.test-d.ts` passes 11 tests and 64 assertions. eslint on the cookie paths exits 0. `bun run typecheck` reports nothing in the cookie paths; the only errors are in other agents' files, such as test/jwt.test.ts.

All 11 round-3 issues are fixed and each one has a test:
- Name/MAC collision: CookieSigner.ts:76,86,140 rejects non-token names, tested at test/cookie.test.ts:361-369.
- maxAge cap: CookieSigner.ts:125,129 caps the lifetime, and :104 rejects stamps outside the Date range. Tested at test/cookie.test.ts:431-451 (MAX_SAFE_INTEGER, 10**12, 10 years, year 9999, and a forged out-of-range stamp).
- Domain type guard: CookieSerializer.ts:73, tested with `{ domain: 123 }` at test/cookie.test.ts:237.
- OutgoingResponse: CookieResponse.ts:2,82 now uses the core type.
- KeyObject keys: CookieSigner.ts:49-52 builds both keys once with createSecretKey.
- Shared HMAC: a spy test at test/cookie-plugin.test.ts:472-490 asserts `unsign` is called once per request.
- SECRET_MISSING with the cookie absent: test/cookie-plugin.test.ts:233-236.
- Dropped signed cookie: the exact issue `{ path: ['session'], code: 'invalid_type' }` is asserted at test/cookie-plugin.test.ts:467.
- Type tests: ambient optional members are checked at test-d/cookie.test-d.ts:108-116, and CookieSignOptions, CookieSameSite and CookiePriority at :119-127.
- Prototype chain walk: subclasses C and D plus the null-prototype exit at test/cookie-plugin.test.ts:121-126.

Tests check behavior, not only that lines run. They assert exact Set-Cookie lines, MAC formats and frozen results. They check that no values or secrets leak into the 422 body or the logs (cookie-plugin.test.ts:533-563). They check scope ordering and replacement (:265-286) and the remaining lifetime kept by resign (:403-422). Integration tests run through a real app with listen() and driver.dispatch, including 404, 500 for a route added after listen(), tsh schemas and Node-style headers. Tests are deterministic: setSystemTime is reset in afterEach in both files, spies are restored in finally/afterAll, and there are no timers or network calls.

The remaining gaps are untested guards that sit on lines already covered, so line coverage cannot reveal them.
- The domain length guard: the only "too long" case, `${'a'.repeat(1020)}.com` at test/cookie.test.ts:229, is exactly 1024 chars, which is not over MAX_ATTRIBUTE_SIZE. It is rejected by the DOMAIN regex, not by the length check. My probe confirmed regexOK=false, while a 1087-char domain made of valid 63-char labels passes the regex and is rejected only by the length guard.
- The PATH exclusion of '<': no test exercises it.
- The parser's SP/HTAB-only trimming: no test exercises it.

- [minor] `test/cookie.test.ts:229` — The invalid-options case `{ domain: `${'a'.repeat(1020)}.com` }` is meant to test the length guard, but it is 1024 chars. That is not greater than MAX_ATTRIBUTE_SIZE (1024), and the value is rejected only because the DOMAIN regex caps a label at 63 chars. Probe: DOMAIN.test(that) === false. The `options.domain.length > CookieSerializer.MAX_ATTRIBUTE_SIZE` check at CookieSerializer.ts:73 is never what rejects a value. Deleting it keeps every test green and keeps 100% line coverage, because it shares a line with the regex check.
  - **fix:** Replace or extend the case with a regex-valid domain over 1024 chars: `{ domain: Array(17).fill('a'.repeat(63)).join('.') }` (1087 chars; probe confirms DOMAIN.test is true and serialize throws INVALID_OPTION only because of the length guard). Also add a positive case: a regex-valid domain of exactly 1024 chars must serialize.
- [minor] `test/cookie.test.ts:231` — The PATH regex at CookieSerializer.ts:8 deliberately excludes '<' (0x3C), DEL (0x7F) and non-ASCII, but the path cases only test ';', '\n' and length. A mutant that loosens PATH to `/^[^;\x00-\x1f]*$/` (RFC 6265 path-value) survives, and the deliberate '<' hardening is never pinned. A probe confirmed '/<x' is rejected today.
  - **fix:** Add `{ path: '/a<b' }`, `{ path: '/a\x7fb' }` and `{ path: '/ção' }` to the invalid-options table. Add a positive case for an allowed edge character, e.g. `serialize('a','v',{ path: '/a=b:~' })` -> 'a=v; Path=/a=b:~'.
- [minor] `test/cookie.test.ts:74` — CookieParser.#trim (CookieParser.ts:47) strips only SP/HTAB, as RFC 6265 §5.4 requires, but the trim test only uses ' ' and '\t'. A regression to String.prototype.trim(), which also strips NBSP, \v and line terminators, would pass every test. A probe showed that today `a= x ` keeps the NBSPs and `b=\vy` keeps the \v.
  - **fix:** Add `expect({ ...CookieParser.parse('a= x ; b=\vy') }).toEqual({ a: ' x ', b: '\u000by' })` to the 'trims SP/HTAB' test.
