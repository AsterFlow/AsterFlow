## STATUS: DONE (score 10/10/10, 100% lines)

Date: 2026-11-16. Final testing phase: `bun test --coverage test/csrf*.test.ts` 51 pass / 0 fail; all 13 files under plugins/csrf/src at 100.00% lines (100% funcs except trivial const/type-only rows). tstyche 6/6; scoped eslint clean; typecheck filtered to csrf clean. Full suite `bun test test`: 1483 pass / 0 fail across 59 files.

Cleanup adopted: request.locals (csrfResponse/csrfToken) replaces the WeakMap binding; core body limit (request.maxBodyBytes, memoized getBody) replaces Content-Length check/raw.body inference; maxBodyBytes kept as public alias option; no toUpperCase on getMethod; AnyAsterRequest everywhere (CsrfRequestInstance deprecated alias).

Remaining coreRequests: per-call body limit `getBody({ maxBytes })` (currently the plugin temporarily scopes request.maxBodyBytes for its read).

---

## STATUS: CLEANUP (fix round 2 applied; awaiting review, set DONE (cleanup) once it passes)

Date: 2026-11-16

Core APIs adopted, workarounds removed:
- request→response WeakMap (`CsrfStore.bindResponse/response`) and `#tokens` → `request.locals.csrfResponse` / `request.locals.csrfToken` (`RequestLocals` augmented in types/asterflow.d.ts).
- Plugin Content-Length-only cap, `inMemory` raw.body inference and `request.extend({ body })` → memoized `request.getBody()` under the core limit. `maxBodyBytes` stays public as an alias: min(app limit, option) is applied to `request.maxBodyBytes` only during the plugin's read, then restored. `BodyTooLargeError` or `bodyState === 'streamed'` → BODY_NOT_INSPECTED. Chunked bodies are now read (counted).
- `getMethod().toUpperCase()` removed (core guarantees upper case).
- `CsrfRequestInstance` = `AnyAsterRequest` (kept as a deprecated alias); casts in CsrfSession/CsrfGuard removed.
- Note: Fastify pre-parsed bodies are bounded by Fastify's own `bodyLimit` (core does not re-check Content-Length there).

Round 2: documented the memoized-error invariant in CsrfGuard.#read; added a 4-adapter test (Node/Bun/Express/Fastify) asserting 403 (never 413) and that the app limit is restored. coreRequest: per-call body limit `getBody({ maxBytes })`.

Checks: csrf tests 51 pass / 0 fail; every plugins/csrf/src file 100.00% lines; tstyche 6/6; eslint scoped clean; typecheck filtered clean.
