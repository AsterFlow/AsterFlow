export const meta = {
  name: 'asterflow-plugins-dev',
  description: 'Develop cors, cookie, rate-limit, auth, openapi plugins: research → implement → scored review loop to 10 → 100% coverage',
  phases: [
    { title: 'Research', detail: 'per plugin: codebase + spec analysis → design' },
    { title: 'Implement', detail: 'per plugin: code, tests, type tests, README' },
    { title: 'Review', detail: '3 expert reviewers score 0-10 with evidence; fixer iterates until all 10' },
    { title: 'Test', detail: '100% line coverage, typecheck, lint, full suite' },
  ],
}

// ---------- concurrency: user rule = max 3 simultaneous subagents ----------
let active = 0
const waiters = []
async function run(prompt, opts) {
  while (active >= 3) await new Promise((resolve) => waiters.push(resolve))
  active++
  try { return await agent(prompt, opts) } finally {
    active--
    const next = waiters.shift()
    if (next) next()
  }
}

const REPO = args.repo

const CONVENTIONS = `
REPO: ${REPO} (bun monorepo, TypeScript, run everything from that directory). AsterFlow is an HTTP framework running on Node/Bun/Express/Fastify adapters.

HARD RULES
- Only create/edit files inside: plugins/<NAME>/** , test/<NAME>.test.ts (and test/<NAME>-*.test.ts), test-d/<NAME>.test-d.ts. Other plugins are being developed IN PARALLEL by other agents: never touch core/, packages/, other plugins, bunfig.toml, tsconfig*, eslint config, package.json at root, bun.lock. If you need a core/framework change, DO NOT make it: implement the best workaround inside your plugin and list the request in your output (coreRequests).
- Do NOT add npm dependencies and do NOT run bun install/add (concurrent installs corrupt the lockfile). Use node:crypto / WebCrypto / node built-ins. Workspace deps already declared in plugins/<NAME>/package.json: @asterflow/plugin, request, response, router (+ dev: adapter, asterflow core). If you need another @asterflow/* workspace package (e.g. auth -> @asterflow/cookie), you may add it to your own package.json dependencies as "workspace:../<dir>" — it is already linked in node_modules.
- Code identifiers in English; comments may be pt-BR (match repo style). Public API must be class/object based — the user dislikes loose exported helper functions (e.g. prefer class CookieSigner with methods / static methods over exported functions). Plugin export follows existing plugins: \`export const <name>Plugin = Plugin.create({ name }).config(...)...\` plus \`export default\`.
- When verifying, other agents may have work-in-progress errors in THEIR paths: filter typecheck/test output to your own paths. Commands: \`bun run typecheck\` (filter), \`bunx eslint plugins/<NAME> test/<NAME>*.test.ts test-d/<NAME>.test-d.ts\`, \`bun test test/<NAME>*.test.ts\`, \`bun test --coverage test/<NAME>*.test.ts\` (every file under plugins/<NAME>/src must show 100.00 in the % Lines column; type-only files may show no row), \`bunx tstyche test-d/<NAME>.test-d.ts\`.

FRAMEWORK FACTS (verified)
- Plugin builder: packages/plugin/src/controllers/Plugin.ts — create/config/decorate/derive/extends/on/mixin. Hooks: onRequest({instance, request, response, router, context, logger, plugin}) can return an AsterResponse to short-circuit; onResponse runs ONLY after a successful handler (not on 404, short-circuit, 422, thrown errors); beforeInitialize/afterInitialize(app, context, logger). README: packages/plugin/README.md (Mixins section).
- Per-app Mixins (packages/plugin/src/mixin/*.ts): Mixin.into(Class).overwrite/around/inject(before|after)/accessor/add, or stage-3 decorators @Mixin.target(Class) + Mixin.of(Class), @Mixin.inject/around/overwrite/accessor; register with Plugin.mixin(...). Compiled on app.listen(); methods exist only on objects created by the app after listen(). Good reference implementation: plugins/multipart/src/controllers/MultipartRequest.ts (adds helpers to AsterRequest).
- Request: packages/request/src/controllers/Request.ts (AsterRequest: raw, url, getBody/getHeaders/getMethod/getPathname, extend). Header names are lowercased.
- Response: packages/response/src/controllers/Response.ts (status helpers success/badRequest/unauthorized/forbidden/tooManyRequests..., header(), setCookie(), private serialize() = the point where headers/body are flushed — mixable). Error JSON shape: errorBody(status, code, message, details?) from @asterflow/response.
- Core: core/src/controllers/Asterflow.ts — app.routes() lists registered Method entries {path, route, methods, url}; protected handleRequest/runHandler; app.logger (Logger with debug/info/warn/error, child()).
- Route-level options pattern (see plugins/multipart): runtime \`MethodClass.prototype.<x> = function(opts){ return this.extend({ <x>: opts }) }\` + \`declare module '@asterflow/router' { interface RouteExtensions { <x>?: ... } interface MethodClass<...> { <x>(...): ... } }\` in a .d.ts imported by index; read at runtime via router?.route.extensions.<x> inside onRequest.
- Middleware: packages/router/src/controllers/Middleware.ts (new Middleware({ name, onRun({request,response,schema,context,next}) })), used via new Method({ use: [mw] }).
- Tests use bun:test; see test/mixin.test.ts and test/multipart-utils.test.ts for how to build an app (new AsterFlow({ driver: new Adapter({runtime: Runtime.Node, listen: () => {}}) })), call Reflect.apply(app.listen, app, [{}]), and dispatch a request through app.driver.dispatch with a request built from app.classes.get(Request). Type tests use tstyche (see test-d/multipart.test-d.ts).
- zod in repo is 3.25.67 (v3 API; 'zod/v4' subpath exists); router schemas are zod v3 ZodTypeAny or @caeljs/tsh AbstractShape.
`

const PLUGINS = {
  cookie: `@asterflow/cookie (dir plugins/cookie). Typed cookie parsing on requests (lazy, cached, RFC 6265 parsing, decodeURIComponent safe), signed cookies (HMAC-SHA256 with secret rotation: array of secrets, timingSafeEqual), optional schema validation of cookies, response helper to set signed cookies (around/extend existing AsterResponse.setCookie; check its signature) and clearCookie. Expose a reusable class (e.g. CookieSigner / CookieParser) that @asterflow/auth will import to read a token from a cookie.`,
  cors: `@asterflow/cors (dir plugins/cors). Spec-compliant CORS (Fetch standard): origin option true|string|string[]|RegExp|function(origin, request) (async allowed); credentials (never reflect '*' with credentials); methods, allowedHeaders (default reflect Access-Control-Request-Headers), exposedHeaders, maxAge; preflight (OPTIONS + Access-Control-Request-Method) answered with 204 in onRequest even for unknown paths (onRequest runs before 404); Vary: Origin (and Access-Control-Request-Headers on preflight) on every response including errors/404; per-route override/disable via route extension. Decide carefully where headers are set so they also appear on 404/422/500 (setting them on the response object in onRequest persists to error paths that reuse the same response; verify in core).`,
  'rate-limit': `@asterflow/rate-limit (dir plugins/rate-limit). Limits by key (default client IP; trustProxy option for X-Forwarded-For/Forwarded; fallback to raw socket address for node/express/fastify raw requests, documented limitation on Bun), algorithms fixed-window and sliding-window (or token bucket), pluggable async Store interface with MemoryStore (expiry cleanup, no timers leaking in tests — unref()), standard headers (IETF RateLimit-Policy/RateLimit or RateLimit-Limit/Remaining/Reset + Retry-After), 429 via errorBody, skip(request) and keyGenerator options, per-route override via route extension (e.g. .rateLimit({ limit, window }) or false).`,
  auth: `@asterflow/auth (dir plugins/auth). Depends on @asterflow/cookie (already implemented — read plugins/cookie first and reuse its classes for cookie token source). JWT verification and signing implemented with WebCrypto/node:crypto (HS256/384/512, RS256, ES256, EdDSA if feasible), exp/nbf/iat/iss/aud checks with clockTolerance, JWKS URL support with kid lookup and cache, strategies: bearer JWT, API key (header/query, timing-safe compare, async validate fn), token sources: Authorization header, cookie. Typed request.user (generic per plugin config or declare module augmentation), route guards via route extension (e.g. .auth({ roles, scopes, optional })) and/or a Middleware, 401 with WWW-Authenticate vs 403 semantics, never leaking verification details. Security first: alg confusion protection (no 'none', algorithm allowlist bound to key type).`,
  openapi: `@asterflow/openapi (dir plugins/openapi). Generate an OpenAPI 3.1 document from app.routes() (core API just added): paths (convert :param / dynamic segments to {param} — inspect @asterflow/url-parser Analyze/ast and router path syntax incl. optional/wildcard), methods, request body/query schemas from Method.getSchema() (zod v3 -> JSON Schema converter implemented in-plugin as a class covering common types: object, string(+formats/min/max/regex), number/int, boolean, enum, nativeEnum, literal, array, tuple, union/discriminatedUnion, optional/nullable/default, record, date, effects/transform/pipe, lazy guard; tsh schemas best-effort or documented as unsupported), route-level metadata via route extension (.openapi({ summary, description, tags, operationId, deprecated, responses, security, hide })), info/servers/security schemes config, serve JSON at /openapi.json and docs UI (Scalar via CDN HTML) at /docs, both configurable/disableable; doc generated lazily and cached after listen. Validate structure against OpenAPI 3.1 basics in tests.`,
}

const DESIGN = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    publicApi: { type: 'string', description: 'exact exported classes/types/config and usage example' },
    files: { type: 'array', items: { type: 'string' } },
    mechanism: { type: 'string', description: 'which hooks/mixins/route extensions and why, with file:line evidence from core' },
    specNotes: { type: 'string', description: 'standards/spec rules (with source URLs) the implementation must honor' },
    edgeCases: { type: 'array', items: { type: 'string' } },
    testPlan: { type: 'array', items: { type: 'string' } },
    coreRequests: { type: 'array', items: { type: 'string' } },
  },
  required: ['summary', 'publicApi', 'files', 'mechanism', 'specNotes', 'edgeCases', 'testPlan', 'coreRequests'],
}

const REVIEW = {
  type: 'object',
  properties: {
    score: { type: 'integer', minimum: 0, maximum: 10 },
    justification: { type: 'string', description: 'fact-based: cite file:line for every claim' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
          file: { type: 'string' },
          line: { type: 'integer' },
          problem: { type: 'string' },
          fix: { type: 'string' },
        },
        required: ['severity', 'file', 'problem', 'fix'],
      },
    },
  },
  required: ['score', 'justification', 'issues'],
}

const REPORT = {
  type: 'object',
  properties: {
    done: { type: 'boolean' },
    changedFiles: { type: 'array', items: { type: 'string' } },
    notes: { type: 'string' },
    coreRequests: { type: 'array', items: { type: 'string' } },
  },
  required: ['done', 'changedFiles', 'notes', 'coreRequests'],
}

const FINAL = {
  type: 'object',
  properties: {
    coverage: { type: 'string', description: 'per-file % lines for plugins/<NAME>/src from bun coverage output' },
    allLines100: { type: 'boolean' },
    tests: { type: 'string', description: 'pass/fail counts' },
    typecheckClean: { type: 'boolean' },
    lintClean: { type: 'boolean' },
    typeTests: { type: 'string' },
    notes: { type: 'string' },
  },
  required: ['coverage', 'allLines100', 'tests', 'typecheckClean', 'lintClean', 'typeTests', 'notes'],
}

const LENSES = [
  { key: 'correctness-security', text: 'Senior security & protocol engineer. Check spec compliance (cite RFC/Fetch/OWASP sections), security pitfalls, correctness of every branch, edge cases (unknown routes, errors, adapters Node/Bun/Express/Fastify raw shapes), concurrency, resource leaks.' },
  { key: 'architecture-dx', text: 'AsterFlow maintainer. Check consistency with framework conventions (Plugin builder, per-app Mixins used where appropriate and correctly, route extensions, errorBody, hook semantics — e.g. onResponse not running on errors), class-based public API (no loose exported helper functions), English identifiers, type safety (no any leaks, good inference, declare module augmentation correct), README quality, minimal and efficient code (no duplicated checks, no per-request allocations that could be per-app).' },
  { key: 'tests', text: 'Test engineer. Run the tests and coverage yourself. Check 100% line coverage of plugins/<NAME>/src, that tests assert behavior (not just execute lines), cover failure paths and edge cases from the spec, integration through a real app (listen + dispatch), type tests (tstyche) for public types, deterministic tests (no real timers/network leaks).' },
]

async function develop(name) {
  const brief = PLUGINS[name]
  const ctx = `${CONVENTIONS.replaceAll('<NAME>', name)}\n\nPLUGIN: ${brief}`
  log(`[${name}] start`)

  const design = await run(
    `${ctx}\n\nPHASE: RESEARCH/ANALYSIS (read-only — do not edit files). Read the relevant framework code (cite file:line), study the existing plugins (plugins/multipart, plugins/fs), and research the governing specs/best practices on the web (cite URLs). Produce a precise design for @asterflow/${name}: public API, files, mechanism (hooks/mixins/route extensions and why), spec rules, edge cases, and a test plan that reaches 100% line coverage with meaningful assertions.`,
    { label: `research:${name}`, phase: 'Research', schema: DESIGN })
  if (!design) return { name, status: 'failed', stage: 'research' }

  const impl = await run(
    `${ctx}\n\nPHASE: IMPLEMENTATION. Implement @asterflow/${name} following this design (you may improve it if you find flaws — explain in notes):\n${JSON.stringify(design)}\n\nDeliver: source under plugins/${name}/src (index.ts exports plugin + public classes/types), plugins/${name}/README.md (same structure/tone as plugins/multipart/README.md), tests test/${name}.test.ts (unit + integration through a real app), type tests test-d/${name}.test-d.ts. Run the scoped checks until green and coverage is 100% lines.`,
    { label: `implement:${name}`, phase: 'Implement', schema: REPORT })
  if (!impl) return { name, status: 'failed', stage: 'implement' }

  const coreRequests = [...design.coreRequests, ...impl.coreRequests]
  const history = []
  let round = 0
  let stalled = 0
  let lastKey = ''
  while (true) {
    round++
    const reviews = (await parallel(LENSES.map((lens) => () => run(
      `${ctx}\n\nPHASE: EXPERT REVIEW, round ${round}. You are: ${lens.text}\nReview the current implementation of @asterflow/${name} (plugins/${name}/**, test/${name}*.test.ts, test-d/${name}.test-d.ts) — read the code and RUN the scoped checks. Do NOT edit files. Score 0-10: 10 only if there is nothing left to fix in your lens. Every score must be justified with facts (file:line). List every issue with a concrete fix.${history.length ? `\nPrevious rounds (verify each was really fixed):\n${JSON.stringify(history.at(-1))}` : ''}`,
      { label: `review:${name}:${lens.key}:r${round}`, phase: 'Review', schema: REVIEW })))).filter(Boolean)

    const scores = reviews.map((r) => r.score)
    const issues = reviews.flatMap((r) => r.issues)
    log(`[${name}] round ${round}: scores ${scores.join('/')} — ${issues.length} issues`)
    history.push({ round, scores, issues })
    if (reviews.length === LENSES.length && scores.every((s) => s === 10)) break

    const key = issues.filter((i) => i.severity !== 'minor').map((i) => `${i.file}:${i.problem.slice(0, 60)}`).sort().join('|')
    stalled = key && key === lastKey ? stalled + 1 : 0
    lastKey = key
    if (stalled >= 2 || round >= 6) {
      log(`[${name}] escalating after round ${round}`)
      return { name, status: 'escalate', round, design, impl, history, coreRequests }
    }

    const fix = await run(
      `${ctx}\n\nPHASE: FIX (round ${round}). Address EVERY issue below (blocker, major and minor). If you disagree with an issue, do not ignore it silently: fix it or explain with evidence in notes. Re-run the scoped checks; keep coverage at 100% lines.\nIssues:\n${JSON.stringify(issues)}\nReviewer justifications:\n${JSON.stringify(reviews.map((r) => r.justification))}`,
      { label: `fix:${name}:r${round}`, phase: 'Review', schema: REPORT })
    if (fix) coreRequests.push(...fix.coreRequests)
  }

  const final = await run(
    `${ctx}\n\nPHASE: EXTENSIVE TESTING. For @asterflow/${name}: run \`bun test --coverage test/${name}*.test.ts\`, the type tests, scoped eslint and typecheck. If any file under plugins/${name}/src is below 100.00% lines, or any check fails, add meaningful tests/fixes (only in your allowed paths) until everything is green. Then run the FULL suite \`bun test test\` and report (failures in other plugins' paths are not yours — mention them only).`,
    { label: `test:${name}`, phase: 'Test', schema: FINAL })

  log(`[${name}] done after ${round} review round(s)`)
  return { name, status: 'done', rounds: round, final, history: history.map((h) => ({ round: h.round, scores: h.scores, issues: h.issues.length })), coreRequests: [...new Set(coreRequests)] }
}

// cookie first-class dependency of auth; everything else independent (semaphore keeps ≤3 agents)
const cookie = develop('cookie')
const others = ['cors', 'rate-limit', 'openapi'].map((name) => develop(name))
const auth = cookie.then(() => develop('auth'))
const results = await Promise.all([cookie, ...others, auth])
return results