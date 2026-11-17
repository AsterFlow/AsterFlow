## STATUS: DONE (score 10/10/10, 100% lines)

Date: 2026-11-16 (extensive testing phase, re-verified)

- `bun test --coverage test/session*.test.ts`: 42 pass / 0 fail; % Lines 100.00 on every file under plugins/session/src (% Funcs: Session 95.65, SessionIdGenerator 75.00, SessionManager 94.74 = known bun decorator/static artifact).
- tstyche 8/8 (26 assertions); eslint scoped clean; typecheck clean on session paths.
- Full suite `bun test test`: 1483 pass / 0 fail.
- Remaining coreRequests: optional public CookieState reuse from @asterflow/cookie.

## STATUS: DONE (score 10/10/10, 100% lines)

Date: 2026-11-16

- `bun test --coverage test/session*.test.ts`: 42 pass / 0 fail. % Lines 100.00 on every file under plugins/session/src (MemoryStore, Session, SessionError, SessionIdGenerator, SessionManager, SessionRequest, index, types/session). % Funcs < 100 on a few files is the known bun decorator artifact.
- tstyche test-d/session.test-d.ts: 8 tests / 26 assertions pass. eslint (scoped): clean. typecheck (session paths): clean.
- Full suite `bun test test`: 1166 pass / 6 fail — all failures in other workflows' paths (auth: AuthGuard standalone; http-proxy: ProxyError body, SSRF, redirect, header hooks, 502/504). None in session.
- Remaining coreRequests: optional public CookieState reuse from @asterflow/cookie (items 1-3 resolved by core, see Cleanup round).

# plugin-session — status

Status: IMPLEMENTED (tests green, 100% lines, tstyche green, eslint clean, typecheck clean for session paths).

- Source: plugins/session/src (index, types/session.ts, types/asterflow.d.ts, controllers/{Session,SessionManager,SessionRequest,MemoryStore,SessionIdGenerator,SessionError}).
- Tests: test/session.test.ts, test/session-store.test.ts, test-d/session.test-d.ts.
- Persists via core onSend hook; store closed in onClose. Depends on @asterflow/cookie (workspace) as a library only.
- Core requests: only optional public CookieState reuse (onSend ordering and request-scoped storage were resolved by core; see Cleanup round).

## Fix round 2 (2026-11-16)
- Idle throttle: only touches when the new deadline advances >= idleTimeout/2 (no touch storm near the absolute deadline).
- 5xx (saveOnError off) with a dead old ID (regenerate/expired): clearing cookie sent.
- finalize idempotent (`done` flag); SessionState.store is SessionStore<SessionData> (no cast).
- `install/bind/line/finalize` and `SessionInit.onStale` marked `@internal`; plugins/session/tsconfig.json has stripInternal.
- Adapter smoke tests over Bun/Fastify/Express send paths.
- Coverage note: % Funcs < 100 for SessionAdapter/SessionResponse (both since deleted)/SessionIdGenerator/Session/SessionManager is a bun instrumentation artifact (decorator wrappers, static initialisers, default arrow params); % Lines is 100. Same pattern in plugins/multipart MultipartRequest (66.67% funcs via mixin decorators).
- [SUPERSEDED by Cleanup round: `.requires<{ secrets }>()`] `secrets` stays optional in the type: core `InferConfigArgument` is `Partial<config>`, so a plugin cannot require a key (core request).

## Fix round 3 (2026-11-16)
- [SUPERSEDED by Cleanup round: `.requires<{ secrets }>()`] `secrets` required at the type level: NOT possible inside the plugin. `packages/plugin/src/types/plugin.ts:44` `InferConfigArgument<P> = Partial<Props['config']>` and `Plugin.config<T>(defaults)` uses one type for defaults and user input. Core request: `Plugin.config<Input, Defaults>` (or required-keys support) so `.use()` can demand `secrets`, with defaults typed `Omit<SessionConfig,'secrets'>`. Until then, runtime check SECRET_MISSING at listen(); README now says so explicitly; test-d locks the current (optional) type.
- Tests: removed `raw as never` / `request as never` in dispatch helpers. Main suite uses the Bun adapter (raw = web Request, typed exactly); adapter smoke tests are generic over `R extends Runtime` with `Raw<R> = ConstructorParameters<typeof Request<R>>[0]` — only the Fastify/Express stand-in raws keep a single explicit `as unknown as Raw<R>` (the plugin reads headers via RequestAbstract, not raw).
- Coverage (SessionAdapter/SessionResponse since deleted): % Funcs < 100 (SessionResponse 50, SessionAdapter 66.67, SessionIdGenerator 75, Session/SessionManager ~95) is a bun coverage artifact: stage-3 decorator wrappers (@Mixin.target/@Mixin.around etc.), static initialisers and default-param arrows are counted as functions but never invoked as such. % Lines is 100.00 everywhere. Same pattern in plugins/multipart/src/controllers/MultipartRequest.ts (mixin decorators, 66.67% funcs / 100% lines). Requirement is % Lines only.

## Cleanup round (2026-11-16)
- Adopted core APIs (.handoff/core-fixes.md items 3, 4, 6, 10):
  - `onSend` with `{ final: true }` replaces the `SessionAdapter` `Adapter.dispatch` mixin (deleted, no longer exported). `SessionManager.finalize` persists once and writes the line via `response.appendCookie(line)` on the response actually sent, with a once-per-response `appliedTo` guard (coexists with handler/cookiePlugin lines). [Originally `setCookie(name, rest)` — SUPERSEDED by Cleanup fix round 2: appendCookie + appliedTo] `SessionResponse` serialize mixin also deleted (no response-keyed state needed). `onFinal` not used: it runs after the response is sent, too late for Set-Cookie.
  - `request.locals.session` (`RequestLocals` augmentation, type `SessionLocals`) replaces the #pending/#lines/#responses WeakMaps. Only per-app #apps/#states remain.
  - `.config<Omit<SessionConfig,'secrets'>>()` + `.requires<{ secrets }>()`: `.use(sessionPlugin)` without secrets is a compile error; runtime SECRET_MISSING kept. README updated; test-d asserts it.
  - `AnyAsterRequest` / `AsterResponse` parameters; HeaderSource/StatusSource and the generic `session<D>` cast removed (`session()` returns `Session<SessionData>`).
- `done` flag kept: the adapter error path (send throws) still re-runs all `onSend` hooks including final ones; covered by a test.
- Behaviour change (intended): when a later non-final onSend throws, the session now sees the real final status (500) and follows `saveOnError` (previously it persisted against the pre-replacement 200).
- Checks: 41 pass / 0 fail, 100.00 % Lines on all session files; tstyche 8/8; eslint clean; typecheck clean on session paths.

## Cleanup fix round 2 (2026-11-16)
- `finalize` writes the line with `response.appendCookie(line)` (no fake name/value via `setCookie`); `pending.appliedTo` prevents duplicates when the final hook re-runs on the same response. A handler's own `setCookie('sid', ...)` now coexists instead of being overwritten (test pins the exact line).
- `Meta`/`SessionLocals` marked `@internal` (stripInternal). `getStatus()` used directly. README secrets sentence split.
- Checks: 42 pass / 0 fail, 100.00 % Lines; tstyche 8/8; eslint clean; typecheck clean on session paths.

- Coverage must be measured with the glob `test/session*.test.ts` (MemoryStore reaches 100% lines only together with test/session-store.test.ts).
