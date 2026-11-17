export const meta = {
  name: 'asterflow-plugin',
  description: 'One AsterFlow plugin: research → implement → scored expert review loop until 10 → 100% line coverage',
  phases: [
    { title: 'Research', detail: 'codebase + specs → design' },
    { title: 'Implement', detail: 'code, tests, type tests, README' },
    { title: 'Review', detail: '3 expert reviewers score 0-10 with evidence; fixer iterates until all 10' },
    { title: 'Test', detail: '100% line coverage, typecheck, lint, full suite' },
  ],
}

// ai-memory rule: max 3 simultaneous sub-agents per wave (per workflow)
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

const NAME = args.name
const REPO = args.repo
const EXTRA = (args.extraPaths || []).join(', ')
const CORE = !!args.core
const HANDOFF = `.handoff/${CORE ? 'core-runtime' : 'plugin-' + NAME}.md`

const CONVENTIONS = `
REPO: ${REPO} (bun monorepo, TypeScript, run everything from that directory). AsterFlow is an HTTP framework running on Node/Bun/Express/Fastify adapters.

HARD RULES
${CORE ? '- CORE MODE: allowed paths are core/**, packages/{adapter,request,response,plugin,router}/**, test/core-runtime*.test.ts and other test files of those packages, test-d/core-runtime.test-d.ts, READMEs of touched packages. NEVER touch plugins/** (plugin workflows run in parallel and depend on the current API): changes must stay additive and backward compatible.' : `- Only create/edit files inside: plugins/${NAME}/** , test/${NAME}.test.ts (and test/${NAME}-*.test.ts), test-d/${NAME}.test-d.ts${EXTRA ? `, ${EXTRA}` : ''}. Other plugins AND core changes are being developed IN PARALLEL by other workflows: never touch core/, packages/, other plugins, bunfig.toml, tsconfig*, eslint config, root package.json, bun.lock. If you need a core/framework change, DO NOT make it: implement the best workaround inside your plugin and list it in coreRequests.`}
- You may also update ${HANDOFF} (status buffer) when told.
- Do NOT run bun install/add and do NOT add npm dependencies (concurrent installs corrupt the lockfile); already-declared deps in plugins/${NAME}/package.json are installed. Use node:* built-ins / WebCrypto. You may add another @asterflow/* workspace package to your package.json dependencies as "workspace:../<dir>" (all are linked in node_modules).
- Code identifiers in English; comments may be pt-BR (repo style). Public API must be class/object based — the user dislikes loose exported helper functions (prefer classes with methods/static methods). Plugin export follows existing plugins: \`export const <camelName>Plugin = Plugin.create({ name })...\` plus \`export default\`.
- Other workflows have work in progress: filter typecheck/test output to your own paths. Commands: \`bun run typecheck\` (filter to your paths), \`bunx eslint plugins/${NAME} test/${NAME}*.test.ts test-d/${NAME}.test-d.ts\`, \`bun test test/${NAME}*.test.ts\`, \`bun test --coverage test/${NAME}*.test.ts\` (every file under plugins/${NAME}/src must show 100.00 in % Lines; type-only files may have no row), \`bunx tstyche test-d/${NAME}.test-d.ts\`.

FRAMEWORK FACTS (verified)
- Plugin builder: packages/plugin/src/controllers/Plugin.ts — create/config/decorate/derive/extends/on/mixin. Hooks: onRequest({instance, request, response, router, context, logger, plugin}) may return an AsterResponse to short-circuit and runs BEFORE the 404 check; onResponse runs ONLY after a successful handler (not on 404, short-circuit, 422, thrown errors); beforeInitialize/afterInitialize(app, context, logger). Headers set on the response object in onRequest persist to 404/422/500 paths that reuse it (core/src/controllers/Asterflow.ts handleRequest). Docs: packages/plugin/README.md (Mixins section).
- Per-app Mixins (packages/plugin/src/mixin/*.ts): Mixin.into(Class).overwrite/around/inject(before|after)/accessor/add, or stage-3 decorators @Mixin.target(Class) + Mixin.of(Class), @Mixin.inject/around/overwrite/accessor; register via Plugin.mixin(...). Compiled on app.listen(); only objects created by the app after listen() get them. Reference: plugins/multipart/src/controllers/MultipartRequest.ts.
- Request: packages/request/src/controllers/Request.ts (AsterRequest: raw, url, getBody/getHeaders/getMethod/getPathname, extend); header names lowercased. Response: packages/response/src/controllers/Response.ts (status helpers, header(), setCookie(), private serialize() = flush point, mixable). Error JSON: errorBody(status, code, message, details?) from @asterflow/response.
- Core: core/src/controllers/Asterflow.ts — app.routes(), protected handleRequest/runHandler, app.logger, app.classes (per-app ClassRegistry). Adapter: packages/adapter/src/controllers/Adapter.ts (dispatch, classes, logger) and packages/adapter/src/adapters/*.ts.
- Route-level options pattern (plugins/multipart): runtime \`MethodClass.prototype.<x> = function(opts){ return this.extend({ <x>: opts }) }\` + \`declare module '@asterflow/router' { interface RouteExtensions {...} interface MethodClass<...> {...} }\` in a .d.ts imported by index; read via router?.route.extensions.<x> in onRequest.
- Middleware: packages/router/src/controllers/Middleware.ts used via new Method({ use: [mw] }).
- Existing sibling plugins for patterns: plugins/multipart, plugins/fs, and (in development, may be incomplete) plugins/cookie, cors, rate-limit, auth, openapi.
- Tests: bun:test; see test/mixin.test.ts for building an app (new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })), Reflect.apply(app.listen, app, [{}]), dispatching via app.driver.dispatch with a request from app.classes.get(Request). Type tests: tstyche (test-d/multipart.test-d.ts).
`

const ctx = `${CONVENTIONS}\n\nPLUGIN @asterflow/${NAME}: ${args.brief}`

const DESIGN = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    publicApi: { type: 'string' },
    files: { type: 'array', items: { type: 'string' } },
    mechanism: { type: 'string', description: 'hooks/mixins/route extensions and why, with file:line evidence' },
    specNotes: { type: 'string', description: 'spec/best-practice rules with source URLs' },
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
    justification: { type: 'string', description: 'fact-based, cite file:line for every claim' },
    issues: { type: 'array', items: { type: 'object', properties: {
      severity: { type: 'string', enum: ['blocker', 'major', 'minor'] }, file: { type: 'string' }, line: { type: 'integer' },
      problem: { type: 'string' }, fix: { type: 'string' } }, required: ['severity', 'file', 'problem', 'fix'] } },
  },
  required: ['score', 'justification', 'issues'],
}
const REPORT = {
  type: 'object',
  properties: { done: { type: 'boolean' }, changedFiles: { type: 'array', items: { type: 'string' } }, notes: { type: 'string' }, coreRequests: { type: 'array', items: { type: 'string' } } },
  required: ['done', 'changedFiles', 'notes', 'coreRequests'],
}
const FINAL = {
  type: 'object',
  properties: {
    coverage: { type: 'string' }, allLines100: { type: 'boolean' }, tests: { type: 'string' },
    typecheckClean: { type: 'boolean' }, lintClean: { type: 'boolean' }, typeTests: { type: 'string' }, notes: { type: 'string' },
  },
  required: ['coverage', 'allLines100', 'tests', 'typecheckClean', 'lintClean', 'typeTests', 'notes'],
}
const LENSES = [
  { key: 'correctness-security', text: 'Senior security & protocol engineer. Spec compliance (cite RFC/standard sections), security pitfalls, correctness of every branch, edge cases (unknown routes, errors, Node/Bun/Express/Fastify raw shapes), resource leaks, performance hot paths.' },
  { key: 'architecture-dx', text: 'AsterFlow maintainer. Consistency with framework conventions (Plugin builder, per-app Mixins used where appropriate and correctly, route extensions, errorBody, hook semantics), class-based public API (no loose exported helper functions), English identifiers, type safety (no any leaks, good inference, correct declare module), README quality, minimal efficient code (no duplicated checks, per-app instead of per-request work).' },
  { key: 'tests', text: 'Test engineer. Run tests and coverage yourself. 100% line coverage of plugins/<NAME>/src, tests assert behavior (not just execute lines), failure paths and spec edge cases covered, integration through a real app (listen + dispatch), tstyche type tests for public types, deterministic tests (no leaking timers/sockets/network).' },
]

let design = { coreRequests: [] }, impl = { coreRequests: [] }
if (!args.resume) {
phase('Research')
  design = await run(
    `${ctx}\n\nPHASE: RESEARCH/ANALYSIS (read-only — do not edit files). Read the relevant framework code (cite file:line), study sibling plugins, research the governing specs/best practices and the most popular equivalents (Express/Fastify/Hono/Elysia packages) on the web (cite URLs). Produce a precise design: public API, files, mechanism, spec rules, edge cases, and a test plan reaching 100% line coverage with meaningful assertions.`,
    { label: `research:${NAME}`, phase: 'Research', schema: DESIGN })
  if (!design) return { name: NAME, status: 'failed', stage: 'research' }
  
  phase('Implement')
  impl = await run(
    `${ctx}\n\nPHASE: IMPLEMENTATION. Implement @asterflow/${NAME} following this design (improve it if you find flaws — explain in notes):\n${JSON.stringify(design)}\n\nDeliver: source under plugins/${NAME}/src (index.ts exports plugin + public classes/types), plugins/${NAME}/README.md (same structure/tone as plugins/multipart/README.md), tests test/${NAME}.test.ts (unit + integration through a real app), type tests test-d/${NAME}.test-d.ts. Run the scoped checks until green with 100% line coverage.`,
    { label: `implement:${NAME}`, phase: 'Implement', schema: REPORT })
  if (!impl) return { name: NAME, status: 'failed', stage: 'implement', design }
  
  }
const resumeNote = args.resume ? `\nRESUMING a previous session: the code already exists on disk. Read ${HANDOFF} first — it holds the research design and the OPEN ISSUES of the last review round (some files may have been left half-edited by an interrupted fix agent: check them). Verify each open issue against the current code.` : ''
phase('Review')
const coreRequests = [...design.coreRequests, ...impl.coreRequests]
const history = []
let round = 0, stalled = 0, lastKey = ''
while (true) {
  round++
  const reviews = (await parallel(LENSES.map((lens) => () => run(
    `${ctx}\n\nPHASE: EXPERT REVIEW, round ${round}. You are: ${lens.text.replaceAll('<NAME>', NAME)}\nReview the current implementation (${CORE ? 'core-runtime changes: git diff core/ packages/, test/core-runtime*.test.ts, test-d/core-runtime.test-d.ts — streaming bodies, getBodyStream, upgrade API, close()/beforeClose/onClose, onSend, getIp' : `plugins/${NAME}/**, test/${NAME}*.test.ts, test-d/${NAME}.test-d.ts`}): read the code and RUN the scoped checks. Do NOT edit files.${round === 1 ? resumeNote : ''} Score 0-10; 10 only if nothing is left to fix in your lens. Justify with facts (file:line). List every issue with a concrete fix.${history.length ? `\nPrevious round (verify each issue was really fixed):\n${JSON.stringify(history.at(-1))}` : ''}`,
    { label: `review:${lens.key}:r${round}`, phase: 'Review', schema: REVIEW })))).filter(Boolean)
  const scores = reviews.map((r) => r.score)
  const issues = reviews.flatMap((r) => r.issues)
  log(`round ${round}: scores ${scores.join('/')} — ${issues.length} issues`)
  history.push({ round, scores, issues })
  if (reviews.length === LENSES.length && scores.every((s) => s === 10)) break
  const key = issues.filter((i) => i.severity !== 'minor').map((i) => `${i.file}:${i.problem.slice(0, 60)}`).sort().join('|')
  stalled = key && key === lastKey ? stalled + 1 : 0
  lastKey = key
  if (stalled >= 2 || round >= 6) {
    log(`escalating after round ${round}`)
    return { name: NAME, status: 'escalate', round, history, coreRequests: [...new Set(coreRequests)] }
  }
  const fix = await run(
    `${ctx}\n\nPHASE: FIX (round ${round}). Address EVERY issue below (blocker, major, minor). If you disagree, fix it or justify with evidence in notes — never ignore silently. Re-run scoped checks; keep 100% line coverage.\nIssues:\n${JSON.stringify(issues)}\nReviewer justifications:\n${JSON.stringify(reviews.map((r) => r.justification))}`,
    { label: `fix:r${round}`, phase: 'Review', schema: REPORT })
  if (fix) coreRequests.push(...fix.coreRequests)
}

phase('Test')
const final = await run(
  `${ctx}\n\nPHASE: EXTENSIVE TESTING. Run \`bun test --coverage ${CORE ? 'test/core-runtime*.test.ts test/core-asterflow.test.ts test/adapter-error.test.ts test/request.test.ts test/response.test.ts' : `test/${NAME}*.test.ts`}\`, the type tests, scoped eslint and typecheck${CORE ? ', and bun run build && bun run scripts/verify-packages.ts' : ''}. If any ${CORE ? 'changed core file' : `file under plugins/${NAME}/src`} is below 100.00% lines or a check fails, add meaningful tests/fixes (allowed paths only) until green. Then run the FULL suite \`bun test test\` and report (failures in other workflows' paths are not yours — just mention them). Finally prepend to ${HANDOFF} a section '## STATUS: DONE (score 10/10/10, 100% lines)' with date, coverage numbers and remaining coreRequests (keep the rest of the file as history).`,
  { label: `test:${NAME}`, phase: 'Test', schema: FINAL })

return { name: NAME, status: 'done', rounds: round, final, history: history.map((h) => ({ round: h.round, scores: h.scores, issues: h.issues.length })), coreRequests: [...new Set(coreRequests)] }