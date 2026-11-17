## STATUS: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16 — follow-up 3 (pedidos de @asterflow/auth: retryAfter false, publicCode string/generic, desafio inseguro lança JWTError INTERNAL; AuthError migrado para JWTError.toResponse) validado na fase de testes extensivos.
- `bun test --coverage test/jwt*.test.ts`: 128 pass / 0 fail; todos os arquivos em plugins/jwt/src com 100.00% Lines.
- `bun test --coverage test/auth*.test.ts`: 46 pass / 0 fail; todos os arquivos em plugins/auth/src com 100.00% Lines.
- tstyche jwt+auth: 2 arquivos, 22 testes, 86 asserções. eslint escopado (jwt+auth): limpo. typecheck escopado: 0 erros.
- Suite completa `bun test test`: 1439 pass / 0 fail (58 arquivos).

### coreRequests remanescentes
- Namespace por plugin no objeto `plugins` do contexto (evitar colisão de chaves de config).
- Hook `.jwt<P>()` por rota segue necessário: augmentação global de MethodClass não enxerga o generic de config do plugin.

---

## STATUS: FOLLOW-UP 3 (pedidos de @asterflow/auth) implementado, FIX round 1 — aguardando revisão

Data: 2026-11-16.
- `JWTErrorResponseOptions.retryAfter?: number | false`: `false` omite e preserva Retry-After prévio; número fora de delay-seconds (inteiro seguro >= 0) é omitido (sem lançar).
- `JWTErrorResponseOptions<P extends string = JWTPublicCode>` + `toResponse<P>()`: publicCode do chamador (ex.: UNAVAILABLE), controles removidos.
- Desafio explícito vazio/inseguro (`''`, `['']`, CR/LF/NUL) lança `JWTError` INTERNAL antes de escrever; sem Bearer substituto. `false`/`[]` omitem. JSDoc + README atualizados.
- Auth migrado: `AuthError.toResponse` usa `JWTError.toResponse({ publicCode, message, challenge, retryAfter: validDelay ? retryAfter : false })`; removidos prior/removeHeader, send(errorBody) manual e comentários de coreRequest. test/auth.test.ts: desafio CR/LF agora espera JWTError (sem header).
- `bun test --coverage test/jwt*.test.ts test/auth*.test.ts`: 174 pass / 0 fail; 100.00% Lines em plugins/jwt/src e plugins/auth/src. tstyche jwt+auth: 22 testes / 86 asserções. eslint e typecheck escopados limpos.

---

## STATUS: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16 — follow-up 2 (pedido de @asterflow/auth: challenge false/[], applyHeaders/publicCode/message overrides, AuthChallenge.parse) validado.
- `bun test --coverage test/jwt*.test.ts`: 126 pass / 0 fail; todos os arquivos em plugins/jwt/src com 100.00% Lines (Funcs <100 apenas por quirk do Bun em classes estáticas).
- tstyche test-d/jwt.test-d.ts: 13/13 testes, 53 asserções. eslint escopado: limpo. typecheck: 0 erros.
- Suite completa `bun test test`: 1414 pass / 0 fail.

### coreRequests remanescentes
- Namespace por plugin no objeto `plugins` do contexto (evitar colisão de chaves de config).
- Hook `.jwt<P>()` por rota segue necessário: augmentação global de MethodClass não enxerga o generic de config do plugin.

---

## STATUS: FOLLOW-UP 2 (pedido de @asterflow/auth) implementado, FIX round 1 — aguardando revisão

Data: 2026-11-16.
- (a) DONE — `JWTErrorResponseOptions.challenge?: string | readonly string[] | false`; `false` ou `[]` omitem `WWW-Authenticate` em 400/401/403 (JSDoc avisa que em 401 viola RFC 9110 §15.5.2; escolha do chamador). `''`/inseguro continua caindo no Bearer gerado. test/jwt-auth-api.test.ts:113 agora espera undefined para `[]`.
- (b) DONE — `JWTError#applyHeaders(response, opts): AsterResponse` (status + WWW-Authenticate/Retry-After, sem corpo/flush); `toResponse` = applyHeaders + `errorBody(status, opts.publicCode ?? publicCode, clean(opts.message) ?? message)`. `describe: true` usa a mensagem (sem controles, quoted) como `error_description`.
- (c) DONE — `AuthChallenge.parse(scheme, value): string | undefined` (`<scheme> 1*SP token68`, esquema sem caixa, `MAX_LENGTH = 8192`, malformado lança JWTError INVALID_REQUEST, esquema inválido TypeError). `BearerToken.fromAuthorization` delega; `BearerToken.PATTERN` mantido como @deprecated. Validação de esquema deduplicada em `static #scheme`.
- Testes: test/jwt-auth-followup.test.ts (unit + app via listen/dispatch); tstyche novo caso em test-d/jwt.test-d.ts; README "Delegating from another auth layer".
- Checks: `bun test --coverage test/jwt*.test.ts` 123 pass / 0 fail, 100.00 % Lines em todo plugins/jwt/src; tstyche 13/13; eslint limpo; typecheck sem erros jwt.

### coreRequests para auth
- Nenhum novo. plugins/auth pode trocar parser próprio por `AuthChallenge.parse` e delegar via `applyHeaders`/`toResponse({ challenge: false, publicCode, message })`.

---

## STATUS: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16 — fase EXTENSIVE TESTING do follow-up (auth APIs).
- `bun test --coverage test/jwt*.test.ts`: 112 pass / 0 fail (6 arquivos); todos os arquivos em plugins/jwt/src com 100.00 em % Lines (% Funcs < 100 em alguns controllers é artefato de inicializadores estáticos do Bun, não linhas).
- `bunx tstyche test-d/jwt.test-d.ts`: 12/12 testes, 45 asserções.
- ESLint escopado: limpo. `bun run typecheck`: sem erros em caminhos jwt.
- Suite completa `bun test test`: 1319 pass / 0 fail em 51 arquivos.
- APIs para @asterflow/auth: `BearerToken.fromAuthorization`, `JWTError.toPublic()` / `toResponse(..., { challenge })`, `AuthChallenge` (quoted-string escaping). plugins/auth ainda não migrado (workflow posterior).

### coreRequests remanescentes
- Namespace por plugin no objeto `plugins` do contexto (evitar colisão de chaves de config).
- Hook `.jwt<P>()` por rota segue necessário: augmentação global de MethodClass não enxerga o generic de config do plugin.

---

## STATUS: FOLLOW-UP (auth APIs) implementado, FIX round 1 — aguardando revisão

### Follow-up: auth APIs (2026-11-16)
- `BearerToken.fromAuthorization(value)`: parser só do header (RFC 6750 b64token, 1*SP); `fromHeaders` delega a ele.
- `JWTError.toPublic(): JWTPublicError` ({ status, publicCode, message }); `toResponse(..., { challenge?: string | readonly string[] })` substitui o Bearer gerado em 400/401/403 (nunca em 503/500). Tipo `JWTErrorResponseOptions` exportado.
- `AuthChallenge` (controllers/AuthChallenge.ts): `quote()` (remove CTLs, escapa `\\` e `"`), `build(scheme, params)` (valida tokens RFC 9110 §5.6.2, cita todo valor, ignora undefined). `BearerToken.challenge` usa-o (o `error` agora é sempre citado).
- Testes: test/jwt-auth-api.test.ts (unit + app); tstyche em test-d/jwt.test-d.ts; README seção "Reusing the building blocks".
- Pendência r1 (merge verify plugin+rota e header inválido com cookie válido): já coberta em test/jwt-plugin.test.ts ("route verify options extend the plugin defaults; a bad header never falls back to the cookie").
- Migração para plugins/auth (próximo workflow): trocar parser próprio por `BearerToken.fromAuthorization`, mapeamento por `JWTError.toPublic()`, desafios por `AuthChallenge.build`/`toResponse({ challenge })`.

### Estado anterior: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16 — fase de testes extensivos concluída.

- `bun test --coverage test/jwt*.test.ts`: 97 pass / 0 fail (5 arquivos: jwt, jwt-crypto, jwt-jwks, jwt-plugin, jwt-vectors). Todos os 16 arquivos em plugins/jwt/src com 100.00% Lines.
- `bunx tstyche test-d/jwt.test-d.ts`: 10/10 pass.
- `bunx eslint plugins/jwt test/jwt*.test.ts test-d/jwt.test-d.ts`: limpo.
- `bun run typecheck`: nenhum erro em caminhos jwt.
- Suíte completa `bun test test`: 920 pass / 0 fail em 39 arquivos.

### coreRequests remanescentes
- Namespace por plugin no objeto `plugins` do contexto, para evitar colisão de chaves de config entre plugins (workaround atual: config aninhada/documentada no plugin).
- Hook `.jwt<P>()` por rota continua necessário porque a augmentação global de MethodClass não enxerga o generic de config do plugin.

---

# @asterflow/jwt — estado ao parar

Workflow de origem: `asterflow-plugin` genérico (run wf_85efe9a3-e57).

### Design (fase de pesquisa)

**summary**

Design for @asterflow/jwt (plugins/jwt): a class-based JOSE/JWT library built on WebCrypto, with no npm dependencies, plus an AsterFlow plugin that adds a `.jwt()` route guard. Facts checked in this session: Bun 1.4.0 WebCrypto supports HMAC, RSASSA-PKCS1-v1_5, RSA-PSS, ECDSA P-256/384/521 (it outputs raw r||s, 64/96/132 bytes) and Ed25519. The RFC 7515 A.1 HS256 vector and the RFC 8037 A.4 Ed25519 vector both reproduce byte-for-byte with crypto.subtle. A JWK carrying alg:"EdDSA" imports fine as Ed25519. A zero-length HMAC key is rejected by Bun itself. The plugin follows the multipart pattern. It derives a JWT instance into the plugin context and also exposes it as `app.jwt` through `.extends`. A runtime `MethodClass.prototype.jwt` stores the route options in `extensions.jwt`, and an `onRequest` guard reads the Bearer token (or an optional cookie), verifies it, and calls `request.extend({ jwt: payload })`. It answers 401 with a `WWW-Authenticate: Bearer` challenge and 403 for insufficient scope. Payload typing comes from a `JWTRegister` interface that users augment (the same idea as FastifyJWT), with a per-route `.jwt<P>()` override, because the global MethodClass augmentation cannot see the plugin's config generic. Default policy: the allowlist is bound to the key, 'none' is never accepted, `exp` is required, there is a token length limit, JWE / nested JWTs / unknown `crit` are rejected, and the header params `jku`/`x5u`/`jwk` are never used to fetch keys. The remote JWKS uses jose's defaults (10 min cache, 30 s cooldown, 5 s timeout), deduplicates in-flight fetches and accepts an injectable fetch. HTTP errors only ever show a coarse public code. ai-memory note for later phases: a global user rule forbids adding any Claude co-author or attribution trailer to commits or PRs.

**publicApi**

All exports are classes, types or constants; there are no loose helper functions.

```ts
// types/jwt.ts
export interface JWTPayload { iss?: string; sub?: string; aud?: string | string[]; exp?: number; nbf?: number; iat?: number; jti?: string; scope?: string | string[]; scp?: string[]; [claim: string]: unknown }
export interface JWTHeaderParameters { alg: JWTAlgorithmName; typ?: string; kid?: string; cty?: string; crit?: string[]; [param: string]: unknown }
export interface JWTRegister {}                     // users augment: declare module '@asterflow/jwt' { interface JWTRegister { payload: MyClaims } }
export type JWTRegisteredPayload = JWTRegister extends { payload: infer P extends JWTPayload } ? P : JWTPayload
export type JWTAlgorithmName = 'HS256'|'HS384'|'HS512'|'RS256'|'RS384'|'RS512'|'PS256'|'PS384'|'PS512'|'ES256'|'ES384'|'ES512'|'EdDSA'|'Ed25519'
export type JWTKeyInput = string | Uint8Array | JsonWebKey | CryptoKey   // string: a PEM when it starts with '-----BEGIN', otherwise a UTF-8 secret
export type JWTDurationInput = number | `${number}${'s'|'m'|'h'|'d'|'w'}`
export interface JWTSignOptions { expiresIn?: JWTDurationInput; notBefore?: JWTDurationInput; issuer?: string; audience?: string|string[]; subject?: string; jwtId?: string | true; kid?: string; typ?: string; header?: Record<string, unknown> }
export interface JWTVerifyOptions { algorithms?: JWTAlgorithmName[]; issuer?: string|string[]; audience?: string|string[]; subject?: string; typ?: string; maxAge?: JWTDurationInput; clockTolerance?: number /*s, default 0*/; requiredClaims?: (keyof JWTPayload & string)[] /*default ['exp']*/; crit?: Record<string, boolean>; maxTokenLength?: number /*default 8192*/; currentDate?: () => Date; isRevoked?: (payload: JWTPayload, header: JWTHeaderParameters) => boolean | Promise<boolean> }
export interface JWTOptions { secret?: string | Uint8Array; privateKey?: JWTKeyInput; publicKey?: JWTKeyInput; keys?: JWTKey[]; jwks?: string | URL | JWKSet | { keys: JsonWebKey[] }; algorithm?: JWTAlgorithmName /*signing alg; default HS256 with secret*/; sign?: JWTSignOptions; verify?: JWTVerifyOptions }
export interface JWTPluginConfig extends JWTOptions { cookie?: string | false /*default false*/; realm?: string /*default 'api'*/ }
export const DEFAULT_JWT_CONFIG: JWTPluginConfig
export interface JWTRouteOptions { optional?: boolean; scopes?: readonly string[]; authorize?: (payload: JWTRegisteredPayload, request: AsterRequest) => boolean | Promise<boolean>; verify?: JWTVerifyOptions /*per-route overrides, e.g. audience*/ ; cookie?: string | false }
export const JWTErrorCodes = { TOKEN_MISSING, TOKEN_MALFORMED, ALG_NOT_ALLOWED, ALG_UNSUPPORTED, SIGNATURE_INVALID, TOKEN_EXPIRED, TOKEN_NOT_YET_VALID, TOKEN_TOO_OLD, CLAIM_MISSING, CLAIM_INVALID, TYP_INVALID, CRIT_UNSUPPORTED, TOKEN_REVOKED, KEY_NOT_FOUND, JWKS_MULTIPLE_KEYS, JWKS_UNAVAILABLE, INVALID_REQUEST, INSUFFICIENT_SCOPE, FORBIDDEN, KEY_INVALID, KEY_TOO_SHORT, KEY_ALG_MISMATCH, SIGNING_KEY_MISSING, PAYLOAD_INVALID } as const

// controllers
export class Base64Url { static encode(bytes: Uint8Array|string): string; static decode(input: string): Uint8Array /*strict [A-Za-z0-9_-], no padding*/; static encodeJSON(v: unknown): string; static decodeJSON<T>(input: string): T }
export class JWTAlgorithm { static readonly TABLE: Readonly<Record<JWTAlgorithmName, AlgorithmSpec>>; static get(alg: unknown): AlgorithmSpec /*throws ALG_UNSUPPORTED ('none' included)*/; static isSymmetric(alg): boolean; static signatureLength(alg): number|undefined }
export class JWTKey { readonly alg: JWTAlgorithmName; readonly kid?: string; readonly cryptoKey: CryptoKey; readonly usage: 'sign'|'verify'
  static async fromSecret(secret: string|Uint8Array, alg: 'HS256'|'HS384'|'HS512', opts?: {kid?: string}): Promise<JWTKey>   // rejects PEM-looking strings and keys shorter than the hash
  static async fromPEM(pem: string, alg, opts?: {kid?: string; usage?: 'sign'|'verify'}): Promise<JWTKey>   // SPKI 'PUBLIC KEY' / PKCS8 'PRIVATE KEY'
  static async fromJWK(jwk: JsonWebKey & {kid?: string; alg?: string}, alg?: JWTAlgorithmName): Promise<JWTKey>
  static async fromCryptoKey(key: CryptoKey, alg, opts?): Promise<JWTKey>
  static async import(input: JWTKeyInput, alg, opts?): Promise<JWTKey>   // dispatcher
  async toPublic(): Promise<JWTKey>   // private -> public via JWK export (strip d,p,q,dp,dq,qi)
  supports(alg: string): boolean; async sign(data: Uint8Array): Promise<Uint8Array>; async verify(data: Uint8Array, signature: Uint8Array): Promise<boolean> }
export class JWTDuration { static toSeconds(input: JWTDurationInput): number }
export class JWTHeader { static parse(segment: string): JWTHeaderParameters; static validate(header, opts: { algorithms: Set<string>; typ?: string; crit?: Record<string, boolean> }): void }
export class JWTClaims { static parse(segment: string): JWTPayload; static validate(payload: JWTPayload, opts: JWTVerifyOptions, nowSeconds: number): void }
export class JWTScope { static of(payload: JWTPayload): Set<string>; static hasAll(payload, required: readonly string[]): boolean; static assertValid(scopes: readonly string[]): void }
export abstract class JWKSet { abstract getKey(header: JWTHeaderParameters): Promise<JWTKey> }
export class LocalJWKSet extends JWKSet { constructor(jwks: { keys: JsonWebKey[] }) }
export class RemoteJWKSet extends JWKSet { constructor(url: string|URL, opts?: { fetch?: typeof fetch; cacheMaxAge?: number /*600_000*/; cooldown?: number /*30_000*/; timeout?: number /*5_000*/; headers?: Record<string,string>; now?: () => number }); reload(): Promise<void>; get fresh(): boolean }
export class JWTError extends Error { readonly name = 'JWTError'; constructor(message: string, readonly code: JWTErrorCode, options?: { cause?: unknown }); static readonly STATUS: Record<JWTErrorCode, number>; static readonly PUBLIC: Record<JWTErrorCode, 'TOKEN_MISSING'|'TOKEN_EXPIRED'|'TOKEN_INVALID'|'INVALID_REQUEST'|'INSUFFICIENT_SCOPE'|'FORBIDDEN'|'JWKS_UNAVAILABLE'|'INTERNAL'>; get status(): number; get publicCode(); toResponse(response: AsterResponse, opts: { realm: string; scopes?: readonly string[] }): AsterResponse }
export class BearerToken { static fromHeaders(headers: Record<string,string>, cookieName?: string|false): { token: string; source: 'header'|'cookie' } | undefined /*throws INVALID_REQUEST on malformed Bearer*/; static readCookie(cookieHeader: string|undefined, name: string): string|undefined; static challenge(p: { realm: string; error?: 'invalid_request'|'invalid_token'|'insufficient_scope'; description?: string; scope?: string }): string }
export class JWT<Payload extends JWTPayload = JWTRegisteredPayload> {
  constructor(options: JWTOptions)            // synchronous; keys imported lazily and memoised
  static for(context: object): JWT            // one instance per plugin context (WeakMap), shared by extends/derive/onRequest
  static decode<P = JWTPayload>(token: string): { header: JWTHeaderParameters; payload: P }   // UNVERIFIED; documented as such
  async ready(): Promise<this>                // imports every configured key; called from derive, so a bad key fails listen()
  async sign(payload: Payload, options?: JWTSignOptions): Promise<string>
  async verify(token: string, options?: JWTVerifyOptions): Promise<{ payload: Payload; header: JWTHeaderParameters }>   // throws JWTError
  get algorithms(): readonly JWTAlgorithmName[] }
export class JWTGuard { static async handle(args: HookArgs, jwt: JWT, config: JWTPluginConfig): Promise<AsterResponse|undefined> }

// index.ts
export const jwtPlugin = Plugin.create({ name: 'jwt' })
  .decorate('creator','Ashu11-A').decorate('version', pkg.version)
  .config<JWTPluginConfig>(DEFAULT_JWT_CONFIG)
  .extends((app, context) => ({ jwt: JWT.for(context) }))            // app.jwt typed
  .derive('jwt', (context) => JWT.for(context).ready())             // plugins.jwt; fails listen on bad keys
  .on('beforeInitialize', ...)   // validates route scopes, warns when routes use .jwt() but no verifying key exists
  .on('onRequest', (args) => JWTGuard.handle(args, JWT.for(args.context), args.context))
export default jwtPlugin

// route extension (types/asterflow.d.ts)
interface RouteExtensions { jwt?: JWTRouteOptions }
interface MethodClass<Props> { jwt<P extends JWTPayload = JWTRegisteredPayload, const O extends JWTRouteOptions = {}>(options?: O): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & { jwt: O extends { optional: true } ? P | undefined : P } }>> }
declare module '@asterflow/request' { interface AsterRequest { jwt?: JWTPayload } }
```
Usage: `new Method({ path: '/me' }).jwt({ scopes: ['read:me'] }).handler(({ request, response }) => response.success(request.jwt.sub))`.

**mechanism**

How the framework is used (evidence from this repo):
1. Plugin builder, packages/plugin/src/controllers/Plugin.ts. `.config()` (36-40) does a shallow `Object.assign`, and `build()` (88-98) does `{...defaultConfig, ...config}`, so nested `sign`/`verify` objects passed by the user replace the defaults wholesale. JWT therefore re-applies its own defaults internally (requiredClaims ['exp'], clockTolerance 0, maxTokenLength 8192). `.decorate` (43-47) and `.derive` (50-57) push resolvers. `.derive` may be async and runs at `listen()` (core/src/controllers/Asterflow.ts:108-111), so `JWT.for(ctx).ready()` imports keys there and a bad PEM, short HMAC secret or alg/key mismatch fails `listen()` instead of the first request. `.extends` (69-76) runs at `app.use()` (Asterflow.ts:84-90) with the same `built.context` object that the resolvers later fill. `JWT.for(context)` memoises in a static WeakMap keyed on that object, so `app.jwt`, `plugins.jwt` and the guard all share one instance (one per `app.use`). `JWT` is constructed synchronously and imports keys lazily, which keeps `extends` synchronous.
2. Handler access. runHandler passes `plugins: this.#context` (Asterflow.ts:214), which is the merged context of every plugin (Asterflow.ts:110). `MethodHandler` in packages/router/src/types/method.ts:79-91 does not type `plugins`, so the typed access path is `app.jwt`, which comes from the `extends` extension type (`use()` return type, Asterflow.ts:83).
3. Guard. The onRequest hooks run before the 404 check and may return an AsterResponse to short-circuit (Asterflow.ts:121-130). With `router` undefined (404) or no `router.route.extensions.jwt`, the guard returns early, as plugins/multipart/src/index.ts and plugins/cookie/src/index.ts do. A CORS preflight (OPTIONS plus `access-control-request-method`) is skipped, because hook order depends on plugin registration order (Asterflow.ts:123). On success it calls `request.extend({ jwt: payload })` (packages/request/src/controllers/Request.ts:24-27). On failure it returns `JWTError.toResponse(response, {realm})`, i.e. `response.setHeader('WWW-Authenticate', challenge).unauthorized(errorBody(401, publicCode, genericMessage))` (Response.ts:112, 119-135; errorBody in packages/response/src/utils/errorBody.ts:25-37). Use 403 via `forbidden()` (Response.ts:113), 400 via `badRequest()`, and 503 via `status(503).send()`.
4. Route extension, same pattern as plugins/multipart/src/controllers/multipartExtension.ts: `MethodClass.prototype.jwt = function (options = {}) { JWTScope.assertValid(options.scopes ?? []); return this.extend({ jwt: options }) }`. `extend` stores the options in `this.extensions` (packages/router/src/controllers/Method.ts:70-75; RouteExtensions in types/method.ts:31-33). The typing goes in types/asterflow.d.ts, mirroring plugins/multipart/src/types/asterflow.d.ts. `ExtendedRequest` (types/method.ts:95-98) omits the ambient optional `jwt?` and intersects `{ jwt: P }`, so `request.jwt` is non-optional on guarded routes.
5. Headers. Header names are lowercased by every adapter (packages/request/src/utils/headers.ts:4-8 for node/express/fastify, packages/request/src/adapters/bun.ts:48-56). Read `authorization` and `cookie` from `request.getHeaders()`. Node joins duplicate headers with ', ', so a comma inside the Authorization value means multiple credentials and gets INVALID_REQUEST 400.
6. No mixin is needed: per-request data uses `request.extend` and the shared instance lives in the context. This avoids the requirement that only objects created after listen() get mixins (packages/plugin/README.md, Mixins section).
7. Testing harness: build the app as in test/cookie-plugin.test.ts (driver `new Adapter({ runtime: Runtime.Node, listen: () => {} })`, `Reflect.apply(app.listen, app, [{}])`, request via `new (app.classes.get(Request))(raw, {getBody, getHeaders, getMethod, getPathname})`, `app.driver.dispatch(req, r => r)`; Adapter.ts:30-42).
8. Crypto: only WebCrypto (`crypto.subtle`) plus `Buffer.from(x,'base64url')` / `toString('base64url')`, after a strict regex check because Buffer silently ignores invalid characters. PEM to DER is done by stripping the armour and base64-decoding. For a private key, a public key for verify is derived by exporting it as JWK, deleting d/p/q/dp/dq/qi and re-importing, which needs an extractable import. When importing a JWK, a sanitised copy is passed with only kty/n/e/crv/x/y/d/k/p/q/dp/dq/qi and without alg/use/key_ops/ext, because WebCrypto cross-checks `alg` against the requested hash. HMAC verification uses `subtle.verify` (constant time), never a string comparison.

**specNotes**

RFC 7519 (JWT), https://www.rfc-editor.org/rfc/rfc7519:
- §7.2 validation steps: the token must have 3 segments, so 5 segments (JWE) means TOKEN_MALFORMED.
- §4.1.4 exp: reject if now >= exp + tolerance.
- §4.1.5 nbf: reject if now < nbf - tolerance.
- §4.1.6 iat: when maxAge is set, reject if now - iat > maxAge + tolerance (TOKEN_TOO_OLD), and reject iat in the future beyond tolerance.
- §4.1.3 aud: a string or an array; at least one value must match the expected value(s); if aud is expected and missing, CLAIM_MISSING.
- NumericDate must be a finite JSON number (fractions allowed). iss/sub/jti must be strings.
- The payload must be a JSON object (not an array or null), decoded from UTF-8 with a fatal TextDecoder.
- §5.2 cty "JWT" (nested JWT) is unsupported and rejected.

RFC 7515 (JWS), https://www.rfc-editor.org/rfc/rfc7515:
- §2 base64url without padding.
- §4.1.11 crit: must be a non-empty array, must not list registered params, and every name must be understood (only those in options.crit); otherwise CRIT_UNSUPPORTED.
- RFC 7797 `b64:false` is unsupported, so reject it unless the token is otherwise valid (it must be listed in crit anyway).
- Signing input = ASCII(b64(header) || '.' || b64(payload)).
- Test vectors in Appendix A.1 (HS256: deterministic, verified here), A.2 (RS256: deterministic), A.3 (ES256) and A.4 (ES512): verify only, with currentDate before exp 1300819380.

RFC 7518 (JWA), https://www.rfc-editor.org/rfc/rfc7518:
- §3.2 HMAC key length must be >= the hash output (32/48/64 bytes), so KEY_TOO_SHORT.
- §3.3 RSA key >= 2048 bits.
- §3.4 ECDSA signature is the raw R||S (64/96/132 bytes; WebCrypto already uses this), and ES256 must use P-256, ES384 P-384, ES512 P-521.
- §3.5 PSS uses MGF1 with the same hash and salt length = hash length.

RFC 8037 (EdDSA in JOSE), https://www.rfc-editor.org/rfc/rfc8037:
- alg "EdDSA", OKP crv Ed25519. Appendix A.4 vector verified byte-for-byte here.
- Ed448 is not supported (WebCrypto support is uneven), so reject it.
- RFC 9864 (fully-specified JOSE algorithms), https://www.rfc-editor.org/rfc/rfc9864, deprecates the polymorphic "EdDSA" in favour of "Ed25519". Accept both for verification; sign with the configured one.

RFC 7517 (JWK/JWKS), https://www.rfc-editor.org/rfc/rfc7517:
- A JWK set is `{keys:[...]}`. Skip, rather than fail on: keys with an unknown kty/crv, `use` other than 'sig', key_ops without 'verify', an `alg` different from the header alg, or private members (d). Never fail the whole set because of one bad key.
- Lookup by kid. With no kid in the header and exactly one compatible key, use it. With several, JWKS_MULTIPLE_KEYS (jose semantics).

RFC 8725 (JWT BCP), https://www.rfc-editor.org/rfc/rfc8725:
- §3.1 algorithm verification: the allowlist is bound to the key. Each JWTKey carries a single alg; HS* can never be verified with an asymmetric/PEM key, and a PEM-looking string is refused as an HMAC secret (CVE-2015-9235 / CVE-2016-10555 alg confusion). 'none' is absent from the table.
- §3.2 validate all crypto operations.
- §3.5 enforce key entropy.
- §3.6 avoid compression: reject the `zip` header.
- §3.7 UTF-8.
- §3.8–3.9 validate iss and aud.
- §3.10 do not trust received claims: never dereference jku/x5u/jwk/x5c from the header.
- §3.11 explicit typing: `verify.typ` (e.g. 'at+jwt', compared case-insensitively with an optional 'application/' prefix stripped).
- §3.12 mutually exclusive validation rules.

RFC 9068 (JWT access tokens), https://www.rfc-editor.org/rfc/rfc9068:
- typ "at+jwt".
- §2.2.3 scope is a space-delimited string. Also accept a `scp` array (Okta/Azure) and an array `scope`.

RFC 6750 (Bearer), https://www.rfc-editor.org/rfc/rfc6750:
- §2.1 credentials = "Bearer" 1*SP b64token, where b64token = 1*(ALPHA/DIGIT/"-"/"."/"_"/"~"/"+"/"/") *"=". The scheme is case-insensitive (RFC 9110 §11.1, https://www.rfc-editor.org/rfc/rfc9110#section-11.1).
- §3.1 no credentials: 401 with `Bearer realm="..."` and NO error code. Invalid/expired: 401 with error="invalid_token". Malformed request: 400 with error="invalid_request". Insufficient scope: 403 with error="insufficient_scope", scope="...".
- The error_description value must avoid `"` and `\`; use only fixed generic descriptions.
- §2 "Clients MUST NOT use more than one method": header and cookie together are tolerated, with the header taking precedence (the behaviour of @fastify/jwt).
- Query-string tokens (§2.3) are not supported.
- RFC 6749 §3.3 scope-token chars %x21/%x23-5B/%x5D-7E: validate route scopes at definition time.

RFC 6265 §5.4 cookie order, https://www.rfc-editor.org/rfc/rfc6265: take the first matching name. Strip DQUOTEs and use a try/catch around decodeURIComponent.

Popular equivalents studied:
- jose createRemoteJWKSet defaults: cacheMaxAge 600000, cooldownDuration 30000, timeoutDuration 5000; the cooldown applies to refetch on an unknown kid; multiple matches throw JWKSMultipleMatchingKeys. https://github.com/panva/jose/blob/main/docs/jwks/remote/interfaces/RemoteJWKSetOptions.md and .../functions/createRemoteJWKSet.md
- @fastify/jwt: header takes precedence over cookie; FastifyJWT interface augmentation for payload/user typing; `trusted` (revocation) hook; error codes such as FST_JWT_AUTHORIZATION_TOKEN_EXPIRED. https://github.com/fastify/fastify-jwt
- Hono jwt middleware: requires alg; `realm` in the WWW-Authenticate challenge; `verification` with iss/aud/typ, where an unset typ accepts only 'JWT' or none. https://hono.dev/docs/middleware/builtin/jwt
- @elysiajs/jwt: named decorator (`jwt`), sign/verify returning payload|false, alg default HS256. https://elysiajs.com/plugins/jwt
- express-jwt (requires `algorithms`, `isRevoked`, `credentialsRequired: false` = our `optional`): https://github.com/auth0/express-jwt
- jwks-rsa (rate limit/cache): https://github.com/auth0/node-jwks-rsa

Our deliberate choices:
- verify throws a typed JWTError (no Elysia-style `false`).
- `exp` is required by default.
- The public HTTP code is coarse (TOKEN_MISSING / TOKEN_EXPIRED / TOKEN_INVALID / INVALID_REQUEST / INSUFFICIENT_SCOPE / FORBIDDEN / JWKS_UNAVAILABLE) with fixed messages. The detailed code goes only to logger.debug, without the token.
- A JWKS outage gives 503 JWKS_UNAVAILABLE (no WWW-Authenticate error) rather than a misleading 401.
- Cookie transport needs CSRF protection: document it and point to @asterflow/csrf.

**edgeCases**

- Token segment count is not 3 (2, 4, or 5 = JWE); an empty segment; an empty signature with alg none -> TOKEN_MALFORMED / ALG_UNSUPPORTED
- Non-base64url characters (+, /, =, whitespace, padding) in any segment are rejected before Buffer decode, because Buffer is lenient
- Header or payload is not valid UTF-8 (fatal TextDecoder), not JSON, or not a plain object (array, null, number) -> TOKEN_MALFORMED / PAYLOAD_INVALID
- Header alg missing, non-string, 'none'/'None'/'NONE', unknown, or outside the allowlist -> ALG_UNSUPPORTED / ALG_NOT_ALLOWED
- Alg confusion: an RS256 public key is configured but the token says HS256 signed with the PEM text as secret -> ALG_NOT_ALLOWED. JWTKey.fromSecret refuses strings starting with '-----BEGIN'
- Key/alg mismatch at import: an EC P-384 key used for ES256, an RSA key for an ES alg, Ed25519 for RS256, RSA < 2048 bits, HMAC secret < hash length, PSS alg with a PKCS1 CryptoKey -> KEY_ALG_MISMATCH / KEY_TOO_SHORT / KEY_INVALID, thrown at listen() through derive(ready)
- PEM with the wrong label (CERTIFICATE, RSA PRIVATE KEY PKCS1), garbage base64 inside the armour, or a private PEM used for verify (derive the public key) / a public PEM used for sign -> SIGNING_KEY_MISSING
- JWK containing alg/use/key_ops/ext that WebCrypto would cross-check: sanitise before import. jwk.alg conflicting with the requested alg -> KEY_ALG_MISMATCH. kty 'oct' accepted only for HS*
- ECDSA signature of the wrong length (DER-encoded instead of raw), or all-zero r/s -> SIGNATURE_INVALID with no throw from WebCrypto
- Tampered payload or header byte, or a signature from another key -> SIGNATURE_INVALID
- exp exactly equal to now -> expired. clockTolerance applies to exp/nbf/iat. exp/nbf/iat as a string, NaN, Infinity, or boolean -> CLAIM_INVALID
- maxAge set but iat missing -> CLAIM_MISSING. iat in the future beyond tolerance -> CLAIM_INVALID
- aud as a string vs an array, expected as a string vs an array, an empty array, non-string members; iss in an allowed list; sub mismatch; requiredClaims including a missing jti
- typ check: 'at+jwt' vs 'application/at+jwt' (case-insensitive, prefix stripped); typ expected but absent -> TYP_INVALID
- crit: empty array, a non-array, a registered param name ('alg'), an unknown extension, or a listed name absent from the header -> CRIT_UNSUPPORTED. b64:false and the zip header are rejected
- cty 'JWT' (nested) is rejected. jku/x5u/jwk/x5c header params are ignored and never fetched
- Tokens longer than maxTokenLength (default 8192) are rejected before any decoding (DoS)
- Duplicate JSON member names: JSON.parse keeps the last one (allowed by RFC 7515 §4). A '__proto__' key stays an own property; never spread the payload into prototypes, and use Object.hasOwn for claim checks
- sign(): expiresIn '15m'/'2h'/'7d'/number; an invalid duration string -> TypeError-like JWTError PAYLOAD_INVALID. Option claims override payload claims. jwtId:true -> crypto.randomUUID(). The header's kid comes from the signing JWTKey
- sign() with only a public key or a JWKS -> SIGNING_KEY_MISSING
- Multiple static keys (rotation): select by kid, then by alg compatibility. Unknown kid -> KEY_NOT_FOUND. No kid and more than one candidate -> try only keys whose alg matches; if more than one, JWKS_MULTIPLE_KEYS
- RemoteJWKSet: the first request triggers a fetch; concurrent verifications share one in-flight promise
- RemoteJWKSet: an unknown kid within the cooldown -> KEY_NOT_FOUND without refetch; after the cooldown -> refetch once
- RemoteJWKSet: a stale cache past cacheMaxAge -> refetch
- RemoteJWKSet: fetch timeout via AbortSignal.timeout -> JWKS_UNAVAILABLE
- RemoteJWKSet: non-2xx, invalid JSON, or missing/non-array keys -> JWKS_UNAVAILABLE; a failed refresh keeps the old cache
- RemoteJWKSet: keys with use 'enc', private 'd', unsupported crv (Ed448, secp256k1), or a different alg are skipped. Imported CryptoKeys are cached per kid+alg
- Authorization header: absent, the 'Basic ...' scheme, or a lowercase 'bearer' scheme (accepted) -> TOKEN_MISSING / ok
- Authorization header: 'Bearer' with no token, multiple spaces, a token with illegal chars, or a comma-joined duplicate header -> 400 invalid_request
- Cookie fallback only when the header is absent. Cookie header with spaces, quoted values, %-encoding (malformed encoding is ignored), the same name twice (first wins), names that are a prefix of another name
- Route .jwt({ optional: true }): no token -> handler runs with request.jwt undefined; an invalid token still -> 401
- Scopes: 'scope' string with multiple spaces, a 'scope' array, a 'scp' array, a missing claim -> 403 with scope="a b" listing the required ones. An invalid scope-token in route options throws at .jwt() call time
- authorize() returning false or throwing -> 403 FORBIDDEN (a throw is logged and gives 403, not 500). isRevoked true -> 401 (public TOKEN_INVALID)
- Unmatched route (404): the guard does nothing and the 404 body is unchanged. A route without .jwt() is untouched. A CORS preflight OPTIONS with access-control-request-method skips the guard
- WWW-Authenticate realm/description escaping: never include token data or error.message; the realm is quoted with \ and " escaped
- An app with two app.use(jwtPlugin, …) on separate apps gets separate JWT instances (WeakMap by context)
- Config shallow merge: the user passes verify: { audience } -> requiredClaims still defaults to ['exp'] because JWT applies its own defaults

**testPlan**

- test/jwt-crypto.test.ts: Base64Url round-trips bytes and strings; decode rejects '+', '/', '=', spaces and the empty string; encodeJSON/decodeJSON; decodeJSON on invalid UTF-8/JSON throws JWTError TOKEN_MALFORMED.
- test/jwt-crypto.test.ts: JWTAlgorithm.get covers all 14 names; 'none', 'HS1' and a non-string throw ALG_UNSUPPORTED; signatureLength for ES256/384/512 is 64/96/132; isSymmetric.
- test/jwt-crypto.test.ts: JWTKey RFC 7515 A.1. Import the k from the RFC JWK; sign the exact signing input and expect signature 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'; JWT.verify succeeds with currentDate=new Date(1300819000*1000) and returns iss 'joe' and the 'http://example.com/is_root' claim.
- test/jwt-crypto.test.ts: RFC 7515 A.2 RS256 is a deterministic exact signature match using the RFC JWK (n,e,d,p,q,dp,dq,qi). A.3 ES256 and A.4 ES512 verify-only from the RFC JWK + token.
- test/jwt-crypto.test.ts: RFC 8037 A.4 Ed25519. JWK d='nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A', x='11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo'; signing 'eyJhbGciOiJFZERTQSJ9.RXhhbXBsZSBvZiBFZDI1NTE5IHNpZ25pbmc' must give 'hgyY0il_MGCjP0JzlnLWG1PPOt7-09PGcvMg3AIbQR6dWbhijcNR4ki4iylGjg5BhVsPt9g7sVvpAr_MuM0KAg' (verified in Bun 1.4.0 during research). Also test the 'Ed25519' alias.
- test/jwt-crypto.test.ts: generate keys once in beforeAll (RSA 2048 for RS/PS, ECDSA P-256/384/521, Ed25519) and export SPKI/PKCS8 PEMs and JWKs. Round-trip sign/verify for every alg via fromPEM, fromJWK and fromCryptoKey. Check toPublic() derives a verify key from a private PEM.
- test/jwt-crypto.test.ts: negative imports. fromSecret with 31 bytes for HS256 -> KEY_TOO_SHORT; a PEM string as a secret -> KEY_INVALID; RSA 1024 -> KEY_TOO_SHORT; P-384 key for ES256, an RSA PEM for ES256, Ed25519 for RS256 -> KEY_ALG_MISMATCH; a bad PEM label or base64 -> KEY_INVALID; JWK kty oct for RS256 -> mismatch; a JWK with conflicting alg -> mismatch; a JWK with alg/use/key_ops present still imports after sanitising.
- test/jwt.test.ts: JWT.sign/verify for HS256 with default options. iat is set and exp is required by default: a token without exp is rejected with CLAIM_MISSING.
- test/jwt.test.ts: sign options expiresIn/notBefore (number and '15m','2h','7d','1w','30s'), issuer/audience/subject, jwtId:true giving a UUID format, typ, the kid header, and extra header params. An invalid duration throws. Option claims override payload claims.
- test/jwt.test.ts: verify negatives, each asserting error.code and error.status: tampered payload, header or signature -> SIGNATURE_INVALID; alg none/unknown -> ALG_UNSUPPORTED; HS256 token against an RS256-keyed JWT (alg confusion using the PEM text as HMAC secret) -> ALG_NOT_ALLOWED.
- test/jwt.test.ts: more verify negatives: segment counts 1, 2, 4 and 5 -> TOKEN_MALFORMED; oversize token; ECDSA signature of the wrong length -> SIGNATURE_INVALID; zip header; b64:false; cty JWT; crit cases (empty, registered name, unknown, understood via options.crit and accepted).
- test/jwt.test.ts: JWTClaims with an injected clock. exp boundary (now==exp is rejected, tolerance accepts); nbf in the future and with tolerance; iat future; maxAge with and without iat.
- test/jwt.test.ts: JWTClaims field checks: aud string/array matrix; iss list; sub; requiredClaims; wrong claim types (string exp, NaN, Infinity, array iss); typ 'at+jwt' vs 'application/AT+JWT' and missing; isRevoked -> TOKEN_REVOKED.
- test/jwt.test.ts: JWT.decode is unverified and returns header+payload; static keys rotation selects by kid; unknown kid -> KEY_NOT_FOUND; sign with a public-only key -> SIGNING_KEY_MISSING; JWT.for(ctx) returns the same instance per object and different instances per object; ready() rejects on a bad key.
- test/jwt.test.ts: JWTScope.of for the scope string (multiple spaces), the scope array and the scp array, and none; hasAll; assertValid rejects a space, '"' and '\\'.
- test/jwt.test.ts: JWTError STATUS/PUBLIC map snapshot. toResponse sets status and the WWW-Authenticate value for TOKEN_MISSING (no error param), TOKEN_EXPIRED, INVALID_REQUEST (400), INSUFFICIENT_SCOPE (403 with scope) and JWKS_UNAVAILABLE (503, no challenge). The body equals errorBody(...) and contains no token or internal message.
- test/jwt.test.ts: BearerToken.fromHeaders for 'Bearer x', 'bearer x', 'Basic x' -> undefined, 'Bearer' -> INVALID_REQUEST, 'Bearer a b' and 'Bearer a,Bearer b' -> INVALID_REQUEST, header beating cookie, cookie fallback, cookie disabled.
- test/jwt.test.ts: BearerToken.readCookie for quoted, %-encoded, malformed-% and duplicate-name values and prefix names; challenge() escaping.
- test/jwt-jwks.test.ts: LocalJWKSet with kid lookup; no kid with one key; no kid with two keys -> JWKS_MULTIPLE_KEYS; keys skipped for use 'enc', key_ops without verify, d present, Ed448/secp256k1 and alg mismatch; empty set -> KEY_NOT_FOUND.
- test/jwt-jwks.test.ts: RemoteJWKSet with a fake fetch counting calls and a fake now(). Concurrent getKey calls lead to 1 fetch; a cached hit leads to 0 extra fetches; an unknown kid within the cooldown means no refetch and KEY_NOT_FOUND; after the cooldown, a refetch finds a rotated key; past cacheMaxAge, a refetch.
- test/jwt-jwks.test.ts: RemoteJWKSet failures: a fetch that never resolves plus timeout=10 -> JWKS_UNAVAILABLE; 500 status, invalid JSON, or {keys:'x'} -> JWKS_UNAVAILABLE while the old cache is kept; headers are forwarded to fetch; reload(); the fresh getter. JWT configured with jwks as a URL string uses RemoteJWKSet with an injected fetch.
- test/jwt-plugin.test.ts (app as in test/cookie-plugin.test.ts): plugin shape (default export === jwtPlugin, name 'jwt'); app.jwt exists after use(); plugins.jwt is the same instance after listen; listen() rejects with a short secret.
- test/jwt-plugin.test.ts: .jwt() stores the options in route.extensions.jwt. A valid Bearer token gives 200 and the handler sees request.jwt.sub. A missing token gives 401, the exact header 'Bearer realm="api"' and body code TOKEN_MISSING. An expired token gives 401 with error="invalid_token" and public code TOKEN_EXPIRED. A tampered token gives 401 TOKEN_INVALID. A malformed header gives 400 invalid_request.
- test/jwt-plugin.test.ts: cookie mode (config cookie:'access_token') works; a route-level cookie:false ignores the cookie. optional:true without a token reaches the handler with jwt undefined; optional:true with a bad token gives 401.
- test/jwt-plugin.test.ts: scopes ['read'] with scope 'read write' gives 200; scopes ['admin'] gives 403 with error="insufficient_scope" and scope="admin". authorize false gives 403 FORBIDDEN, and authorize throwing gives 403 and logs the error. A per-route verify.audience mismatch gives 401.
- test/jwt-plugin.test.ts: a route without .jwt() is unaffected; a 404 still gives ROUTE_NOT_FOUND; a CORS preflight OPTIONS on a methods:['all'] guarded route is not blocked; JWKS down gives 503. Spy on Logger.prototype to silence logs and to assert that debug logs never contain the token string.
- test-d/jwt.test-d.ts (tstyche): .jwt() makes request.jwt equal JWTRegisteredPayload (non-optional); .jwt({ optional: true }) gives P | undefined; .jwt<{ sub: string; role: 'admin' }>() narrows; JWTRegister augmentation changes JWTRegisteredPayload.
- test-d/jwt.test-d.ts: on a route without .jwt(), request.jwt is optional; app.use(jwtPlugin, {...}).jwt is JWT; jwt.sign accepts Payload; jwt.verify resolves {payload: Payload, header}; config rejects an unknown alg literal; RouteExtensions['jwt'] is JWTRouteOptions | undefined.
- Coverage: `bun test --coverage test/jwt*.test.ts` must show 100.00 % Lines for every plugins/jwt/src/**/*.ts. .d.ts files and type-only files are excluded. Every branch in JWTError.STATUS/PUBLIC is reached through the tests above.

### Último relatório de implementação/correção

FIX round 1 is finished, and every one of the 33 issues was addressed. All scoped checks pass: `bun test test/jwt*.test.ts` gives 93 pass and 0 fail (`--rerun-each 3` gives 279 pass), every file under plugins/jwt/src shows 100.00 % Lines, `bunx tstyche test-d/jwt.test-d.ts` passes 10 tests and 32 assertions, eslint is clean, and `bun run typecheck` reports no errors on jwt paths.

Security fixes:
- **JWKS keys:** the JWKS now rejects `kty:'oct'` and any private member (`d`, `k`, `p`, `q`, `dp`, `dq`, `qi`, `oth`). JWT never consults the JWKS for HMAC algorithms. An HS256 token gives KEY_NOT_FOUND even when `verify.algorithms` includes HS256.
- **Bearer header:** the pattern is now `/^bearer +.../i`, so one or more spaces are accepted.
- **Audience:** a new `verify.strictAudience` option defaults to true for both the library and the plugin. When no `audience` is configured, a token with `aud` is rejected with CLAIM_INVALID.
- **sign() claim types:** sign() now runs the new `JWTClaims.assertTypes()` and wraps failures as PAYLOAD_INVALID, with the CLAIM_INVALID error kept as the cause.
- **Wrong `algorithm`:** `{secret, algorithm:'RS256'}` with no key pair throws KEY_ALG_MISMATCH. An `algorithm` that no signing key supports also throws KEY_ALG_MISMATCH; it no longer falls back to `signers[0]`.
- **CryptoKey usages:** `JWTKey.fromCryptoKey` now checks usages (secret needs sign and verify, public needs verify, private needs sign) and throws KEY_INVALID otherwise. The rule is exposed as `JWTKey.USAGES`.
- **No verification key:** guarded routes without one now make `listen()` reject with KEY_INVALID (in beforeInitialize) instead of only logging a warning.
- **CORS preflight:** the shortcut was removed. A guarded OPTIONS route returns 401 even with Access-Control-Request-Method, and the test now asserts that.

JWKS changes:
- `getKeys()` is the new abstract method. `getKey()` is a helper that throws JWKS_MULTIPLE_KEYS when there is more than one key.
- A token without `kid` tries up to `JWKSet.MAX_CANDIDATES` (5) matching keys. A broken key among the candidates is skipped; if none can be imported, the error is KEY_NOT_FOUND with the cause attached.
- JWT tries static keys first, then falls back to the JWKS.
- New options: `maxStale` (default 24h), `maxBytes` (default 512 KiB, body read in chunks, not `json()`) and `maxKeys` (default 100). Fetches now use `redirect:'error'`.
- After a failed fetch there is a cooldown, so a JWKS that never loaded is not fetched again on every request.
- A JWKS_UNAVAILABLE 503 now carries `Retry-After`, set from `JWTError.RETRY_AFTER` (30) or the `toResponse({retryAfter})` option.

Refactors and API changes:
- **Allowlist:** the default allowlist and `canVerify` are now computed once in #loadKeys from the imported keys and stored in the KeyRing as a Set.
- **Breaking API change:** `jwt.algorithms` and `jwt.canVerify` were sync getters derived from raw options. They are now `await jwt.algorithms()` and `await jwt.canVerify()`, because the answer depends on the async key import. This also fixes canVerify for a non-extractable private CryptoKey. Tests were updated.
- **Per-route verify options:** merged once per options object (WeakMap), together with a per-route algorithm Set. `verify(token)` without options reuses the base plan.
- **JWTKey:** stores its AlgorithmSpec in a private field; the HMAC length pre-check was removed. A JWK `{kty:'oct'}` with no `k` now gives KEY_INVALID instead of KEY_TOO_SHORT.
- **Removed members:** `JWTAlgorithm.isSymmetric`, `JWTAlgorithm.signatureLength` and `JWTKey.cryptoKey`. `JWTAlgorithm.names` is kept because it is used to build the allowlist.
- **onRequest hook:** now `(args) => JWTGuard.handle(args)`. The guard checks the route extension first, then uses `args.context.jwt` (the derived instance) and `args.context.realm`. `realm` and `cookie` are now required in `JWTPluginConfig`; the config argument is still Partial.
- **sign() clock:** `JWTSignOptions.currentDate` was added.

Types:
- `.jwt()` now has three overloads keyed on `optional`: `true`, absent or `false`, and a non-literal `boolean`. `.jwt<Claims>({optional:true})` gives `Claims | undefined`.
- The ambient `request.jwt?` is typed as `JWTRegisteredPayload`.
- Negative tstyche cases were added. The registry is checked through `InferJWTRequestFragment<JWTResolvePayload<{payload:Claims}>, {}>`.

JWTDuration: the runtime now rejects whitespace, but I could not make the type match. tsc confirms that TypeScript's `${number}` template itself accepts '15 m', ' 15m', '1e3s' and '0x10s', so the type cannot be narrowed. I documented the difference in the JWTDurationInput JSDoc and the type test.

Tests added:
- RFC vectors are in a new file, test/jwt-vectors.test.ts. They were extracted programmatically from the rfc-editor.org text:
  - RFC 7515 A.2: RS256 signed byte for byte, and verified through JWT.
  - RFC 7515 A.4: ES512 verifies with a 132-byte signature.
  - RFC 7520 §4.1 RS256 and §4.4 HS256: signed byte for byte.
  - RFC 7520 §4.2 PS384 and §4.3 ES512: verify only.
  - Cookbook keys resolved by kid through a JWKS.
- CVE-2018-0114 (`jwk`/`jku`/`x5u` in the header): fetch is never called with the evil URL.
- DER-encoded ES256 signatures are rejected, and signature lengths are asserted for every asymmetric algorithm.
- Duplicate `alg` members: JSON.parse keeps the last one, and the test documents this.
- HS256 sent to a JWKS-only verifier gives ALG_NOT_ALLOWED.
- The timeout aborts the signal, including when the body never ends.
- Plus maxBytes, maxKeys, the outage cooldown, maxStale, the fallback, the plugin defaults merge and header-over-cookie precedence. The tautological assertion and the dead setup were removed.

Config collision: I verified in core that hooks get their own `plugin.context`, so the guard and `app.jwt` are not affected. Only the merged handler `plugins` object can collide. This is documented in the README and the JWTPluginConfig JSDoc, and requested as a core change below. The README was updated for all of the above.

### Pedidos de mudança no core (acumulados)

- A priority or ordering option for onRequest hooks, so CORS preflight and rate limiting can run before authentication whatever the app.use order. Workaround: the JWT guard skips OPTIONS requests that carry access-control-request-method.
- A typed way for a plugin's config generic to reach globally augmented MethodClass builder methods. Workaround: augment the JWTRegister interface, or pass a per-route `.jwt<P, O>()` generic.
- A way for a plugin's generic config type to flow into globally augmented MethodClass builder methods (a typed app-level registry). Workaround: the `JWTRegister` interface augmentation plus a per-route `.jwt<P>()` generic.
- Deep merge, or per-key defaults, in Plugin.build (currently a shallow `{...defaultConfig, ...config}`). Workaround: JWT applies its own nested defaults: requiredClaims ['exp'], clockTolerance 0, maxTokenLength 8192.
- Deep-merge or per-key defaults in Plugin.build (packages/plugin/src/controllers/Plugin.ts:92 does a shallow `{...defaultConfig, ...config}`). Workaround: the JWT class applies its own nested defaults.
- Give each plugin its own context namespace, e.g. `plugins[pluginName]`. listen() flattens every plugin context into one shared #context (core/src/controllers/Asterflow.ts), so keys collide (creator, version, cookie, ...) and the JWT `secret` is visible to every handler. Workaround: the instance sits under the distinctive key `jwt`, and the exposure is documented in the README.
- Hook ordering/priority for onRequest (Asterflow.ts:123-128 runs plugins in registration order). This lets the CORS preflight and rate limiting run before authentication regardless of `app.use` order. Workaround: the JWT guard skips OPTIONS requests that carry access-control-request-method.
- Later: refactor @asterflow/auth to depend on @asterflow/jwt instead of its own JWT code (plugins/auth was not touched).
- Let `all` routes match OPTIONS (and other verbs) in the core, or document that they don't. The reminist lookup only uses the request's own method, so `methods: ['all']` routes did not match an OPTIONS request in tests.
- Namespace plugin contexts. listen() flattens every plugin's config/decorate/derive into one shared #context (Asterflow.ts:110), so keys collide across plugins (creator, version, secret, cookie...). It also exposes plugin secrets (the JWT `secret`) on `plugins` for every handler. Suggestion: `plugins[pluginName]`. Workaround: keep the JWT instance under the distinctive key `jwt` and document the exposure.
- Optional: a `serviceUnavailable` (503) helper on AsterResponse. Workaround: `response.status(503).send(errorBody(...))`.
- Type `plugins` in MethodHandler args (packages/router/src/types/method.ts). runHandler already passes `plugins: this.#context`, but handlers cannot see it in their types. Workaround: the plugin exposes `app.jwt` through Plugin.extends.
- Type `plugins` in the handler arguments (packages/router/src/types/method.ts:79-91 MethodHandler). runHandler already passes `plugins: this.#context` (core/src/controllers/Asterflow.ts:214), but handlers can't see it in their types. Workaround: expose `app.jwt` through Plugin.extends.
- Typed `setHeader` on the shared response in the error path is fine. A `response.status(503)` helper (`serviceUnavailable`) is optional; the workaround is `response.status(503).send(...)`.
- When @asterflow/auth is refactored later, it should depend on @asterflow/jwt instead of its own JWT code. Do not touch plugins/auth now.
- core/src/controllers/Asterflow.ts:118 merges every plugin's context into one shared `plugins` object (`Object.assign(this.#context, plugin.context)`). Top-level config keys (`secret`, `cookie`, `verify`, `sign`, `keys`, `algorithm`) from jwt, session, csrf and cookie overwrite each other there. Please namespace it per plugin (for example `plugins[plugin.name] = plugin.context`), or expose only the `derive`/`decorate` values. Workaround in place: the guard reads its own hook context, and the README tells users to use `app.jwt` / `plugins.jwt`.

### Última rodada de revisão concluída: r1

#### review:tests:r1 — nota 8/10

I ran every scoped check myself and all pass. `bun test --coverage test/jwt*.test.ts` gives 66 pass, 0 fail, and every file under plugins/jwt/src shows 100.00 in % Lines. % Funcs is below 100 in several files, for example JWTDuration.ts at 50 and Base64Url.ts at 83.33, but the gate is on lines. `--rerun-each 5` gives 330 pass, 0 fail, so the tests are stable and deterministic. tstyche passes 8 tests with 19 assertions. eslint is clean on plugins/jwt, test/jwt*.test.ts and test-d/jwt.test-d.ts, and `bun run typecheck` reports no jwt errors; the only errors come from other workflows' files, such as test/openapi.test.ts.

What is done well:
- Tests check behaviour by asserting stable error codes through a shared `code()` helper, not just running lines.
- A real RFC 7515 A.1 HS256 signature is reproduced byte for byte (test/jwt-crypto.test.ts:109), and RFC 8037 A.4 Ed25519 likewise under both alg names (:133). The RFC 7515 A.3 ES256 token verifies (:121).
- Alg confusion is covered, including an HS256 token signed with the RSA public key PEM as the secret (test/jwt.test.ts:90-104). So are alg none/None/NONE, an unknown alg and the inherited name 'toString' (test/jwt-crypto.test.ts:101-105).
- Header checks are covered: zip, cty, b64, typ and crit (test/jwt.test.ts:119-143). Claim boundaries are exact for exp/nbf with and without clockTolerance, and for maxAge (:211-230). The `__proto__` key in a payload is handled (:254).
- Base64url decoding is checked to be strict (test/jwt-crypto.test.ts:73-84). Round trips cover every asymmetric alg through PEM, JWK and CryptoKey (:152-174). Unsafe keys are rejected (:217-258).
- JWKS: concurrent requests share one fetch, the cooldown on an unknown kid works, a stale cache refetches, a failed refresh keeps the old keys, and a timeout maps to JWKS_UNAVAILABLE. All of this uses an injected fetch and clock, with no network (test/jwt-jwks.test.ts:90-165).
- The plugin is tested end to end through a real app (listen() plus driver.dispatch). This covers 401 with the bare challenge or `error="invalid_token"`, 400 invalid_request, 403 with insufficient_scope and the scope list, 403 from authorize(), and 503 with no challenge. It also covers a generic 500 that does not leak details, the cookie transport, CORS preflight, 404s left alone, a bad key making listen() reject, the warning when guarded routes have no key, and debug logs never containing the token (test/jwt-plugin.test.ts:51-224). The logger is spied and restored, and the timeout test's timer is cleared by the code's `finally` at JWKSet.ts:171-173.

Why not 10:
- The test vectors are thin compared with what the spec allows. RFC 7515 A.2 (RS256) and A.4 (ES512) are missing, as are the RFC 7520 §4 vectors.
- Some security edge cases are untested, most importantly a token carrying an attacker's key in its jwk/jku/x5u header.
- The timeout test checks the error code but never checks that the request was actually aborted.
- The type tests have no negative cases and do not test the JWTRegister payload registry.
- There are a few dead or tautological assertions.

- [major] `test/jwt-crypto.test.ts:108` — The RFC test vectors cover only RFC 7515 A.1 (HS256), A.3 (ES256, verify only) and RFC 8037 A.4. RSA PKCS#1 v1.5 has no published vector, yet it is deterministic, so RFC 7515 A.2 (RS256) can be reproduced byte for byte. RFC 7515 A.4 (ES512, P-521, 132-byte r||s) is missing, so the ES512 raw-signature length and padding are never checked against a known-good value. None of the RFC 7520 §4 vectors are used, even though the task asks for 7515/7520 vectors where possible: §4.1 RS256, §4.2 PS384 (verify only), §4.3 ES512, §4.4 HS256.
  - **fix:** Add an RFC 7515 A.2 test: import the RFC's RSA JWK with JWTKey.fromJWK(jwk, 'RS256'), check that sign() reproduces the RFC signature byte for byte, and that JWT verifies it with currentDate=1300819000. Add an A.4 ES512 test that verifies the RFC token with the RFC's P-521 public JWK. Add RFC 7520 §4.1-4.4 tests with the RFC's keys and payload. They are JWS rather than JWT, so either verify the signature through JWTKey.verify on `${protected}.${payload}`, or verify through JWT with requiredClaims: []. For PS384 verify only, since PSS signatures are randomised.
- [major] `test/jwt.test.ts:90` — No test covers a token that brings its own key (CVE-2018-0114 style). The attacker generates a key pair, puts the public key in the header as `jwk` (or a URL in `jku`/`x5u`) and signs with the matching private key. The verifier must ignore that key and reject the token. The code is safe today, since #candidates only uses configured keys (JWT.ts:163-174) and the JWKSet.ts:90 comment says jku/x5u are never followed, but a regression would go unnoticed.
  - **fix:** Add a test with a JWT configured with `jwks: { keys: [legit.jwk] }` and also one with `publicKey` set. Build an ES256 token whose header is `{ alg: 'ES256', jwk: attackerPublicJwk, kid: 'evil' }` and sign it with the attacker's private key; expect KEY_NOT_FOUND or SIGNATURE_INVALID. Add a second token with `jku: 'https://evil.test/jwks'` and an injected fetch spy, and assert the spy is never called with the evil URL.
- [minor] `test/jwt-jwks.test.ts:153` — The timeout test only checks the error code. It never checks that the AbortController actually aborted the fetch (JWKSet.ts:154), so a regression that leaves the request open would pass. The second timeout race, on response.json() at JWKSet.ts:165, is never tested as behaviour: the line is covered, but no test has a body that hangs.
  - **fix:** In server(), store init.signal in state. After the timeout, assert state.signal.aborted === true. Add a case where fetch resolves to a Response whose body never finishes, for example `new Response(new ReadableStream({ start() {} }))`, and expect JWKS_UNAVAILABLE with timeout: 10.
- [minor] `test/jwt-jwks.test.ts:141` — No test pins down what happens when the JWKS has never loaded successfully. With #keys still undefined, every getKey() calls reload() again (JWKSet.ts:122-127): there is no cooldown or caching of the failure, so during an identity-provider outage each incoming request triggers another fetch, deduplicated only while a fetch is in flight. Neither this behaviour nor a deliberate cooldown on failure is tested.
  - **fix:** Add a test: a server returning 500, then getKey() three times at the same `now`, asserting state.calls. If the implementation adds a failure cooldown, which is recommended (reuse #attemptedAt and #cooldown when #keys is undefined), assert calls === 1 inside the cooldown and 2 after it.
- [minor] `test/jwt.test.ts:203` — This assertion is tautological. signOnly.alg is always 'EdDSA', so the ternary always yields JWTKey.fromSecret(SECRET), and the line only re-checks that an HMAC key can verify, which line 199 already shows. It reads as if it tested something about signOnly.
  - **fix:** Replace it with `expect(new JWT({ keys: [signOnly, await JWTKey.fromSecret(SECRET)] }).canVerify).toBe(true)`. This checks that one verifying key among keys that cannot verify is enough.
- [minor] `test/jwt-plugin.test.ts:203` — In the 'JWKS outage' test, lines 203-205 sign an HS256 token and assert that its alg is HS256, then never use it. This is dead setup that obscures the test's intent.
  - **fix:** Delete `const token`, `const es` and the alg assertion. Keep only the ES256 token path.
- [minor] `test/jwt-plugin.test.ts:102` — Per-route `verify` options are merged shallowly with the plugin's `verify` defaults (JWT.ts:124), but no integration test checks that a plugin-level default, such as issuer or typ, still applies on a route that sets only `audience`. Header precedence is also untested here: a request with a malformed or invalid Authorization header and a valid cookie must still fail, and that is only unit-tested (test/jwt.test.ts:357), not checked through the guard.
  - **fix:** Add an app configured with `{ secret, verify: { issuer: 'iss' }, cookie: 'access_token' }` and a route `.jwt({ verify: { audience: 'billing' } })`. Assert that a token with aud billing but the wrong iss gets 401, that one with the right iss and aud gets 200, and that a request with `authorization: 'Bearer bad.token.x'` plus a valid cookie gets 401.
- [minor] `test-d/jwt.test-d.ts:477` — The type tests are almost all positive. Nothing checks that `.jwt()` is unavailable after `.handler()`, as asterflow.d.ts:13 claims. Nothing checks that `.jwt({ scopes: 1 })` or `.jwt({ optional: 'yes' })` are rejected, that JWTKey's constructor is private, or that a JWTDurationInput like '10 years' and an unknown JWTError code are rejected. The JWTRegister augmentation is only checked indirectly through JWTResolvePayload, never through a real `declare module` augmentation that drives `.jwt()` and app.jwt.
  - **fix:** Add `expect(new Method({path:'/x'}).handler(...)).type.not.toHaveProperty('jwt')` and `expect(new Method({path:'/x'}).jwt).type.not.toBeCallableWith({ scopes: 1 })`. Add `expect(JWTKey).type.not.toBeConstructableWith(...)`, `expect<JWTDurationInput>().type.not.toBeAssignableWith('10 years')` and `expect(JWTError).type.not.toBeConstructableWith('x', 'NOPE')`. For the registry, either use a second fixture-scoped check of `InferJWTRequestFragment<JWTResolvePayload<{payload: Claims}>, {}>`, or ask the orchestrator to allow a test-d/jwt-register.test-d.ts file with a real augmentation.
- [minor] `test/jwt-crypto.test.ts:152` — The round trip for every asymmetric alg never checks the encoding of the produced signature. RFC 7518 §3.4 requires raw r||s of 64/96/132 bytes for ES256/384/512, rather than DER, and RFC 8037 requires 64 bytes for EdDSA. A DER-producing signer would still round-trip with a matching verifier, so only the single A.3 vector guards this.
  - **fix:** In the loop, assert `signature.byteLength === JWTAlgorithm.signatureLength(alg)` whenever that value is defined. Also add a case where a DER-encoded ECDSA signature for ES256 (about 70-72 bytes) is rejected by JWT.verify with SIGNATURE_INVALID.
- [minor] `test/jwt.test.ts:119` — Several header edge cases from the specs are untested. A header with duplicate member names (RFC 7515 §5.2 / RFC 8725 §3.7) is untested; JSON.parse silently keeps the last one, for example `{"alg":"none","alg":"HS256"}`. An HS256 token sent to a JWT configured only with a JWKS is also untested: test/jwt-jwks.test.ts:72 asserts the allowlist but never sends the token.
  - **fix:** Add a test with a raw header string containing duplicate `alg` members, to document whether it is accepted, which matches JSON.parse's last-member-wins behaviour, or rejected. Add `expect(await code(jwksJwt.verify(hs256Token))).toBe('ALG_NOT_ALLOWED')` in jwt-jwks.test.ts.

#### review:architecture-dx:r1 — nota 7/10

Every scoped check passes. `bun run typecheck` shows no errors under plugins/jwt, test/jwt* or test-d/jwt*. eslint is clean. `bun test --coverage test/jwt*.test.ts` gives 66 pass and 0 fail, with 100.00 % Lines on every file under plugins/jwt/src. `tstyche test-d/jwt.test-d.ts` gives 8/8 tests and 19/19 assertions.

What follows the framework conventions:
- The plugin uses the same Plugin builder chain as multipart: create/decorate/config/extends/derive/on (plugins/jwt/src/index.ts:24-42).
- The route extension copies the multipart split: the runtime prototype patch is in controllers/jwtExtension.ts:6-10 and the `declare module '@asterflow/router'` block is in types/asterflow.d.ts:14-26. The guard reads it with `router?.route.extensions.jwt` (JWTGuard.ts:20).
- Errors are built with errorBody (JWTError.ts:109) and use fixed public codes and messages (JWTError.ts:44-82).
- The public API is all classes: JWT, JWTKey, JWKSet, JWTError, JWTGuard, BearerToken, Base64Url, JWTScope, JWTDuration. There are no loose exported functions.
- Identifiers are in English.
- Keys are imported once per app through `derive` + `JWT.for(context)` (index.ts:30-32, JWT.ts:62-66), and a missing verification key is flagged at boot (index.ts:33-41).
- Not using a Mixin is correct here, because `request.jwt` is per-request data set with `request.extend` (JWTGuard.ts:44).

What keeps it from a higher score:
1. The CORS-preflight shortcut skips authentication on routes that ask for it. Lookup is per HTTP method (core/src/controllers/Asterflow.ts:144), so the guard only ever sees an OPTIONS request when the user put `.jwt()` on an OPTIONS route. Adding the header `Access-Control-Request-Method` then runs that handler without a token. The test at test/jwt-plugin.test.ts:181 asserts this case returns 200.
2. The type of `request.jwt` can be wrong. `.jwt<Claims>({ optional: true })` types it as required, because TypeScript does not infer the second type parameter `O` when only the first is given, so `O` falls back to its default. The same happens with a non-literal `optional: boolean`.
3. A wrong `algorithm` setting does not raise an error. With `{ secret, algorithm: 'RS256' }` the key falls back to HS256 (JWT.ts:187) and the signer falls back to `signers[0]` (JWT.ts:195).
4. Several checks are duplicated:
   - The allowlist logic is written twice: `#resolveAlgorithms` (JWT.ts:213-232) and `#loadKeys` (JWT.ts:181-197). They use different HMAC tests (`TABLE[...]?.family` vs `isSymmetric`), and the EdDSA alias handling at lines 218-222 repeats what `JWTAlgorithm.compatible` already does.
   - The HMAC key length is checked twice (JWTKey.ts:109-110 and `checked` at line 213).
5. Some work happens on every request that could happen once per app: a new Set in `verify()` (JWT.ts:128), a spread of the options (JWT.ts:124), and a `JWT.for` WeakMap lookup before the route is checked (index.ts:42).
6. Some public members are used only by tests: `JWTAlgorithm.signatureLength`, `JWTAlgorithm.names` (used internally once), and `JWTKey.cryptoKey`.

- [major] `plugins/jwt/src/controllers/JWTGuard.ts:25` — The preflight shortcut lets a request skip auth on a guarded route. Route lookup is per method (core Asterflow.ts:144), so this branch is only reached when the user put .jwt() on an OPTIONS route. Any request with an Access-Control-Request-Method header then runs that handler with no token, and request.jwt is undefined even though it is typed as required. test/jwt-plugin.test.ts:181 asserts this returns 200.
  - **fix:** Remove the shortcut: answering preflights is the CORS plugin's job, and an explicit `.jwt()` on an OPTIONS route has to be enforced. If a preflight carve-out is kept, it must short-circuit with a 204 response and never fall through to the guarded handler. Update the test so a guarded OPTIONS route returns 401 even with that header.
- [major] `plugins/jwt/src/types/asterflow.d.ts:22` — `.jwt<Claims>({ optional: true })` types request.jwt as Claims (required). With only P given explicitly, TypeScript does not infer O and uses its default JWTRouteOptions<P>, where `optional?: boolean` fails `O extends { optional: true }`. The same happens for a non-literal `optional: boolean`. The README works around this with `.jwt<Claims, { optional: true }>`, which is a footgun.
  - **fix:** Replace the second generic with overloads keyed on the argument: `jwt<P extends object = JWTRegisteredPayload>(options: JWTRouteOptions<P> & { optional: true }): MethodClass<... { jwt: P | undefined }>`, then `jwt<P extends object = JWTRegisteredPayload>(options?: JWTRouteOptions<P> & { optional?: false }): MethodClass<... { jwt: P }>`, then a fallback for `optional: boolean` that gives `P | undefined`. Add a tstyche case for `.jwt<Claims>({ optional: true })` and update the README.
- [major] `plugins/jwt/src/controllers/JWT.ts:187` — A wrong `algorithm` setting does not raise an error. With `{ secret, algorithm: 'RS256' }` the secret is imported as HS256, and the signer at line 195 falls back to `signers[0]` when no key matches `algorithm`. Tokens are then signed and accepted with an algorithm the user did not choose. This breaks the rule of one key per algorithm.
  - **fix:** In #loadKeys, throw JWTError(KEY_ALG_MISMATCH) when `secret` is given with a non-HMAC `algorithm` and there is no privateKey or publicKey. Also throw when `algorithm` is set and no signing key has that alg, instead of falling back to `signers[0]`.
- [minor] `plugins/jwt/src/controllers/JWT.ts:213` — The allowlist is computed by #resolveAlgorithms, which re-derives each key's algorithm from the raw options separately from #loadKeys. The two use different HMAC tests (`TABLE[algorithm]?.family === 'HMAC'` vs `JWTAlgorithm.isSymmetric`), and the EdDSA/Ed25519 alias handling (lines 218-222) repeats JWTAlgorithm.compatible. `canVerify` (lines 80-84) repeats the logic a third time and gives the wrong answer for a non-extractable private CryptoKey, which has no verifying key.
  - **fix:** Build the allowlist once in #loadKeys from the imported keys (`keys.map(k => k.alg)`, plus the alias and the asymmetric algorithms when a JWKS is set). Store it in KeyRing as a ReadonlySet, so the Set at line 128 is not rebuilt on every request; only build a new Set when the caller passes `opts.algorithms`. Compute canVerify from the imported keys plus the JWKS.
- [minor] `plugins/jwt/src/controllers/JWTKey.ts:109` — For HMAC JWKs the key length is checked twice: once by decoding `k` (lines 109-110), and again by `checked()` through algorithm.length (line 213).
  - **fix:** Delete lines 109-110 and let `checked()` enforce the minimum. Also store the AlgorithmSpec on the instance so sign() and verify() do not call JWTAlgorithm.get(this.alg) every time.
- [minor] `plugins/jwt/src/index.ts:42` — On every request, including unguarded ones, the hook runs JWT.for(args.context), a WeakMap lookup, before the route extension is checked. The context is also passed twice, as args.context and as a separate `config` argument. JWTGuard.ts:51 repeats the 'api' realm default that DEFAULT_JWT_CONFIG already sets.
  - **fix:** Call `.on('onRequest', (args) => JWTGuard.handle(args))`. Inside, check `router?.route.extensions.jwt` first, then use `args.context.jwt` (the instance created by derive) and `args.context.realm` with no `?? 'api'`.
- [minor] `plugins/jwt/src/controllers/JWT.ts:124` — `{ ...this.#options.verify, ...options }` merges the plugin defaults with the route's verify options again on every guarded request, even though route options are fixed when the route is defined.
  - **fix:** Cache the merged options per route options object in a WeakMap<JWTVerifyOptions, JWTVerifyOptions> on the JWT instance, together with the per-route algorithm Set.
- [minor] `plugins/jwt/src/controllers/JWTAlgorithm.ts:60` — Some public members are used only by tests or are trivial wrappers: JWTAlgorithm.signatureLength (only tests), JWTAlgorithm.isSymmetric (a one-line wrapper over get().family), and JWTKey.cryptoKey (JWTKey.ts:40, only tests). They add API surface that has to be maintained.
  - **fix:** Remove signatureLength and cryptoKey, or document why they are public. Inline isSymmetric as `JWTAlgorithm.get(alg).family === 'HMAC'` where it is used.
- [minor] `plugins/jwt/src/types/asterflow.d.ts:9` — The ambient `request.jwt?` is typed as JWTPayload, not JWTRegisteredPayload. On routes without .jwt() (for example after a manual verify, or in middleware) it ignores the user's JWTRegister augmentation, so the typing differs from guarded routes.
  - **fix:** Type it as `jwt?: JWTRegisteredPayload` and update the 'routes without .jwt()' tstyche case.
- [minor] `plugins/jwt/src/types/jwt.ts:121` — Core merges every plugin's context into one shared `plugins` object (core Asterflow.ts:118). The top-level config keys `secret`, `keys`, `sign`, `verify`, `cookie` and `algorithm` will collide with sibling plugins (cookie, session and csrf also have secret/cookie). The README (plugins/jwt/README.md) only warns that the secret leaks.
  - **fix:** Either nest the key config under a single namespaced key, or list a core change in coreRequests to give each plugin its own namespace in `plugins`. At minimum, document the collision in the README.
- [minor] `plugins/jwt/src/controllers/JWTDuration.ts:7` — PATTERN accepts whitespace ('15 m') and fractional values ('1.5h'), but the JWTDurationInput template type does not allow whitespace. The runtime and the type disagree.
  - **fix:** Drop `\s*` from PATTERN so the runtime matches the `${number}${unit}` type, or widen the type to match.

#### review:correctness-security:r1 — nota 8/10

I ran every scoped check and all pass. `bun test --coverage test/jwt*.test.ts` gives 66 pass and 0 fail, and every file under plugins/jwt/src shows 100.00 in % Lines. ESLint on plugins/jwt plus the jwt tests reports nothing. `bun run typecheck` reports no errors on jwt paths. `bunx tstyche test-d/jwt.test-d.ts` passes 8 of 8 tests.

What the code gets right:
- Strict, canonical base64url decoding (Base64Url.ts:16-25). UTF-8 decoding is fatal (Base64Url.ts:8), per RFC 8725 §3.7.
- Token length is checked before anything else (JWT.ts:150-157). The header alg is checked against the allowlist before the signature (JWT.ts:127-128, JWTHeader.ts:34-36), and the payload is only parsed after the signature is valid (JWT.ts:142), per RFC 8725 §3.1.
- `none` is impossible because it is not in the algorithm table, and lookups use Object.hasOwn (JWTAlgorithm.ts:49-54).
- Each key is bound to its algorithm and key type through OID, kty and curve checks (JWTKey.ts:203-208), so a PEM can never become an HMAC secret (JWTKey.ts:56).
- Minimum key sizes are enforced: HMAC at least the hash size (RFC 7518 §3.2) and RSA at least 2048 bits (RFC 7518 §3.3) (JWTKey.ts:211-220).
- ECDSA signatures are raw r||s with exact lengths 64/96/132 (JWTAlgorithm.ts:41-43, RFC 7518 §3.4). PSS salt equals the hash length (§3.5).
- The `crit` rules follow RFC 7515 §4.1.11 (JWTHeader.ts:58-71). `zip` and `b64:false` are refused.
- Time checks follow RFC 7519: exp uses `now >= exp+tol` and nbf uses `now < nbf-tol` (JWTClaims.ts:48-49).
- Bearer challenges follow RFC 6750 §3/§3.1. A missing token gets no error code, malformed requests get 400 invalid_request, insufficient scope gets 403 with `scope`, and quoting is safe (JWTError.ts:106-131, BearerToken.ts:58-69).
- HTTP bodies only carry public codes (JWTError.ts:44-82).
- Remote JWKS fetches are shared while in flight, unknown kids trigger a refetch at most once per cooldown, there is a timeout with abort, and jku/x5u are never followed (JWKSet.ts:121-174).
- RFC 7515 A.1 and A.3 and RFC 8037 A.4 test vectors are covered (test/jwt-crypto.test.ts:108-145).

Remaining problems, each confirmed with a probe script I ran:
- A JWKS that contains `{kty:'oct',k}` is accepted as an HMAC verification key when `verify.algorithms` includes HS256. This breaks the "public keys only" rule stated at JWKSet.ts:34.
- `Authorization: Bearer  abc` (two spaces) is rejected with INVALID_REQUEST, but RFC 6750 §2.1 allows one or more spaces there (BearerToken.ts:19).
- A token that has an `aud` claim is accepted when no audience is configured, against RFC 7519 §4.1.3 (JWTClaims.ts:59).
- `sign()` accepts a registered claim of the wrong type (exp:'soon') and produces a token that its own verify then rejects (JWT.ts:101).

Other gaps: stale JWKS keys are trusted forever after fetch failures, the JWKS response body has no size limit, there is no Retry-After header on 503, sign() has no injectable clock, and some RFC vectors are still missing (RS256 7515 A.2 and RFC 7520).

- [major] `plugins/jwt/src/controllers/JWKSet.ts:41` — resolve() only excludes entries that have `d`, so a JWKS (remote or local) can supply symmetric `kty:'oct'` keys. I confirmed that `new JWT({ jwks: { keys: [{kty:'oct',k}] }, verify: { algorithms: ['HS256'] } })` verifies an HS256 token. A published JWKS is public, so an HMAC secret in it lets anyone forge tokens, and it breaks the 'public signing keys only' rule in the comment at lines 33-36 (RFC 8725 §3.1/§3.5).
  - **fix:** In the filter, reject `jwk.kty === 'oct'` and any private member (`d`, `k`, `p`, `q`, `dp`, `dq`, `qi`). Also make #resolveAlgorithms and JWTHeader.validate never allow HMAC algorithms when the key comes from a JWKS: in JWT.#candidates, skip the JWKS when JWTAlgorithm.isSymmetric(header.alg). Add a test where an oct entry in the JWKS gives KEY_NOT_FOUND.
- [minor] `plugins/jwt/src/controllers/BearerToken.ts:19` — PATTERN uses `/^bearer (...)$/i` with exactly one space. RFC 6750 §2.1 (`"Bearer" 1*SP b64token`) and RFC 9110 §11.4 allow one or more spaces. I confirmed that `Bearer  abc` returns 400 INVALID_REQUEST.
  - **fix:** Change to `/^bearer +([A-Za-z0-9\-._~+/]+=*)$/i` and add a test that two spaces are accepted.
- [minor] `plugins/jwt/src/controllers/JWTClaims.ts:59` — When `audience` is not configured, a token that carries any `aud` is accepted (I confirmed that aud:'other-service' passes). RFC 7519 §4.1.3 says the JWT MUST be rejected if the recipient does not identify itself in `aud`. Without this check, a token issued for another service can be replayed against this one (RFC 8725 §3.9).
  - **fix:** Add an option such as `verify.strictAudience` (default true in the plugin) that throws CLAIM_INVALID when `aud` is present and `options.audience` is undefined. At minimum, log a warning in beforeInitialize (index.ts:33) when guarded routes exist without `verify.audience`, and document it in the README.
- [minor] `plugins/jwt/src/controllers/JWT.ts:101` — sign() never validates registered claim types or the generated values. A payload with `exp:'soon'`, `aud:5` or `iss:{}` is signed without complaint (confirmed), and the resulting token always fails verify with CLAIM_INVALID. The problem only shows up in production.
  - **fix:** After building `claims`, run the type part of JWTClaims.validate (extract a JWTClaims.assertTypes(payload) static method) and wrap failures as PAYLOAD_INVALID.
- [minor] `plugins/jwt/src/controllers/JWKSet.ts:126` — When a refresh fails, the cached keys are used forever with no limit on staleness. If the IdP removes a compromised key and an attacker can block the JWKS endpoint (DoS or network partition), the removed key stays trusted for as long as fetches keep failing.
  - **fix:** Add `RemoteJWKSetOptions.maxStale` (for example 24h by default). In getKey, rethrow the reload error when `now - fetchedAt > cacheMaxAge + maxStale`. Test it with the injectable `now`.
- [minor] `plugins/jwt/src/controllers/JWKSet.ts:165` — `response.json()` reads a body of any size, and the key list has no length limit. A misconfigured or compromised JWKS URL (or a redirect target) can make the server buffer a huge response. resolve() also scans every entry on each request.
  - **fix:** Read the body with `response.text()` (or the stream) and enforce a byte limit (option `maxBytes`, default 512 KiB). Cap `keys.length` (for example 100) and throw JWKS_UNAVAILABLE when either limit is exceeded. Optionally pass `redirect: 'error'`.
- [minor] `plugins/jwt/src/controllers/JWTError.ts:127` — A 503 for JWKS_UNAVAILABLE is sent without `Retry-After` (RFC 9110 §10.2.3), so clients retry immediately and add load during an IdP outage.
  - **fix:** In the 503 branch, set `response.setHeader('Retry-After', '30')` (configurable, or derived from the JWKS cooldown) before sending.
- [minor] `plugins/jwt/src/controllers/JWT.ts:172` — The JWKS is only consulted when no static key matches. If the token has an unknown kid but there are static compatible keys without a kid, the JWKS is never tried and verification fails with SIGNATURE_INVALID instead of resolving the rotated key. Separately, a JWKS with several keys and a token without a kid always fails with JWKS_MULTIPLE_KEYS (JWKSet.ts:54) instead of trying each candidate, as jose does.
  - **fix:** When static keys fail to verify and a JWKS is configured, fall back to `jwks.getKey(header)`. For tokens without a kid, have JWKSet return all matching candidates (bounded, for example 5) and try each one in #candidates.
- [minor] `plugins/jwt/src/controllers/JWT.ts:100` — sign() uses Date.now() directly. verify() has `currentDate`, but signing has no injectable clock, so tests cannot produce deterministic iat/exp and the two sides are inconsistent.
  - **fix:** Add `currentDate?: () => Date` to JWTSignOptions (or to JWTOptions, shared with verify) and use it in sign.
- [minor] `plugins/jwt/src/controllers/JWTKey.ts:137` — fromCryptoKey does not check `key.usages`. If a secret or public CryptoKey lacks the 'verify' usage, crypto.subtle.verify throws, the error is swallowed at line 181, and the result is a misleading SIGNATURE_INVALID on every request instead of a KEY_INVALID at boot. The same applies to a private key without 'sign'.
  - **fix:** In fromCryptoKey, require `key.usages.includes('verify')` for public keys and `'sign'` for private keys (both for secret keys), otherwise throw KEY_INVALID.
- [minor] `plugins/jwt/src/index.ts:35` — Routes with `.jwt()` but no verification key only produce a warning. They fail closed at runtime (ALG_NOT_ALLOWED, 401 on every request), which hides a configuration mistake behind authentication errors.
  - **fix:** Throw a JWTError(KEY_INVALID) in beforeInitialize instead of warning, or make this configurable. The plugin already fails boot for bad PEMs (comment at index.ts:31), so this would be consistent.
- [minor] `test/jwt-crypto.test.ts:108` — The RFC vectors cover only RFC 7515 A.1 (HS256), A.3 (ES256) and RFC 8037 A.4. The deterministic RS256 vector (RFC 7515 A.2) and the RFC 7520 §4.x cookbook vectors (RS256 §4.1, PS384 §4.2 verify, ES512 §4.3 verify, HS256 §4.4) are missing, although the task asks for them where possible.
  - **fix:** Add RFC 7515 A.2 (an RS256 byte-for-byte sign and verify with the given JWK) and RFC 7520 §4.1-4.4 verification of the published compact serializations. Bypass the RSA ≥2048 check only if the vectors require it; the RFC 7520 RSA key is 2048-bit, so no bypass is needed.

## FIX round 3 (2026-11-16)
- JWKSet: non-OK response now cancels body (keep-alive socket freed); tests cover failing cancel on non-OK / declared / streamed oversize paths.
- JWTGuard: removed `request as AsterRequest` cast; `authorize` request param widened to `AsterRequest<Runtime>` (@asterflow/adapter moved to dependencies, type-only).
- % Funcs < 100: bun lcov exposes only FNF/FNH (no FN names/FNDA). Experiment confirmed: bun counts each class static-field initializer as a function and never marks it hit (class with `static x = 1` -> FNF 3 / FNH 2). Remaining gaps = one per file with static fields; reporter limitation, % Lines 100 everywhere.

## FIX round 4 (2026-11-16)
- lcov generated with a temporary bunfig (`coverageReporter=["text","lcov"]`; the repo bunfig.toml forces `["text"]`, which is why `--coverage-reporter=lcov` writes nothing). For plugins/jwt the lcov contains only FNF/FNH, with **no FN/FNDA lines**, so you cannot tell which function goes uncounted. Gaps are 1 per file: Base64Url 5/6, BearerToken 4/5, JWKSet 31/32, JWTAlgorithm 7/8, JWTClaims 8/9, JWTDuration 1/2, JWTGuard 4/5, JWTHeader 4/5, JWTScope 4/5.
- % Funcs < 100 is a Bun reporter artifact: static field initializers and other synthetic class bodies are counted as functions and never marked hit (minimal repro: a class with `static x = 1` gives FNF 3 / FNH 2). lcov has no FNDA to inspect. % Lines is 100 on every file.
- The `.catch(() => {})` callbacks in JWKSet (non-OK, declared oversize, streamed oversize) DO run: test/jwt-jwks.test.ts:243 and :254 use a body whose `cancel()` throws (the rejection reaches the catch). No new test was needed.
