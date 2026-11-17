export const meta = {
  name: 'asterflow-core-runtime',
  description: 'Core prerequisites: streaming bodies, server/upgrade access, close(), all-responses hook — research → implement → review loop to 10 → tests',
  phases: [
    { title: 'Research', detail: 'core code + adapters + needs of compression/static/proxy/websocket' },
    { title: 'Implement', detail: 'additive, backward-compatible core changes' },
    { title: 'Review', detail: '3 expert reviewers score 0-10; fixer iterates until all 10' },
    { title: 'Test', detail: 'full suite, coverage, type tests, build' },
  ],
}

let active = 0
const waiters = []
async function run(prompt, opts) {
  while (active >= 3) await new Promise((resolve) => waiters.push(resolve))
  active++
  try { return await agent(prompt, opts) } finally { active--; const n = waiters.shift(); if (n) n() }
}

const ctx = `
REPO: ${args.repo} (bun monorepo, TypeScript; run commands from there). AsterFlow HTTP framework with Node/Bun/Express/Fastify adapters.
GOAL: add the core runtime capabilities that upcoming plugins need (each built later by its own workflow):
- @asterflow/compression and @asterflow/static need STREAMING response bodies: AsterResponse must accept ReadableStream (web), Node Readable, AsyncIterable<Uint8Array|string>, Blob/Bun.file, plus optional known length; serialize()/toResponse()/toServerResponse() must pass streams through without buffering (Node: pipe with backpressure + error/abort handling; Bun/Fetch adapters: Response with stream body). Also expose the response status/headers/body before flush so a plugin can wrap the body (compression) — e.g. a public/protected method that returns the outgoing parts.
- @asterflow/http-proxy needs streaming request bodies: a way to get the raw request body as a stream on every adapter (RequestAbstract getBodyStream() or similar) without breaking getBody().
- @asterflow/websocket needs access to the underlying server/upgrade: Node http.Server 'upgrade' event, Bun.serve websocket option + server.upgrade(), Express (http server), Fastify (instance.server). Design an adapter-level API (e.g. adapter.server after listen, an onUpgrade hook / upgrade handler registry) that a plugin can use; Bun needs the websocket handlers passed into Bun.serve options.
- Lifecycle: Adapter.close() as a mixable prototype method (stop the server, resolve when closed) + app.close() calling plugin hooks beforeClose/onClose (add to plugin hook types). listen is currently a readonly own property from options — keep compatibility.
- A hook that runs for EVERY outgoing response (404, short-circuit, 422, thrown errors, adapter errors) right before serialization, e.g. plugin hook 'onSend' ({ request, response, ... }) invoked from Adapter.dispatch / core so helmet/compression/cors can rely on it. Keep 'onResponse' semantics unchanged.
- Optional: request.ip (with documented trust-proxy behavior left to plugins) via RequestAbstract getIp() per adapter (Node socket.remoteAddress, Bun server.requestIP, Express req.socket, Fastify request.ip).

RULES
- Allowed paths: core/**, packages/adapter/**, packages/request/**, packages/response/**, packages/plugin/**, packages/router/** (only if needed), test/** files for these packages (new test files preferred: test/core-runtime*.test.ts), test-d/** for these packages, README.md files of touched packages. NEVER touch plugins/** (many plugin workflows run in parallel and depend on the current API), bunfig.toml, root tsconfig/package.json, bun.lock. Do NOT run bun install / add deps.
- Changes must be ADDITIVE and BACKWARD COMPATIBLE: existing tests (bun test test) must keep passing; plugins under development rely on current exports (AsterResponse API, hooks onRequest/onResponse, Mixin system in packages/plugin/src/mixin, app.routes(), app.classes, Adapter.dispatch/classes/logger). Keep the per-app Mixin system working: new instantiation points must use this.classes.get(...).
- Code in English, comments may be pt-BR. Class/object based API (no loose exported helper functions). Engines: node >= 20 (no Map.groupBy etc.).
- Checks: bun run typecheck (other workflows' plugin paths may have WIP errors — filter to your paths), bun test test (failures only in plugins/** paths are not yours), bun run test:types, bunx eslint <your files>, bun test --coverage (new/changed core files must have 100% line coverage), bun run build && bun run scripts/verify-packages.ts at the end.
- Facts: core/src/controllers/Asterflow.ts (handleRequest/runHandler protected, routes(), classes, listen applies mixins), packages/adapter/src/controllers/Adapter.ts (dispatch, classes resolver, logger), packages/adapter/src/adapters/{node,bun,express,fastify}.ts, packages/request/src/adapters/*.ts (create*Request(request, Ctor)), packages/response/src/controllers/Response.ts (send, serialize private, toResponse, toServerResponse), packages/plugin/src/types/plugin.ts (PluginHooks, HookArgs), packages/plugin/src/mixin/ClassRegistry.ts.
`

const DESIGN = { type: 'object', properties: {
  summary: { type: 'string' }, apiChanges: { type: 'string' }, files: { type: 'array', items: { type: 'string' } },
  perAdapter: { type: 'string' }, compatibility: { type: 'string' }, edgeCases: { type: 'array', items: { type: 'string' } },
  testPlan: { type: 'array', items: { type: 'string' } } },
  required: ['summary', 'apiChanges', 'files', 'perAdapter', 'compatibility', 'edgeCases', 'testPlan'] }
const REVIEW = { type: 'object', properties: {
  score: { type: 'integer', minimum: 0, maximum: 10 }, justification: { type: 'string' },
  issues: { type: 'array', items: { type: 'object', properties: { severity: { type: 'string', enum: ['blocker', 'major', 'minor'] }, file: { type: 'string' }, line: { type: 'integer' }, problem: { type: 'string' }, fix: { type: 'string' } }, required: ['severity', 'file', 'problem', 'fix'] } } },
  required: ['score', 'justification', 'issues'] }
const REPORT = { type: 'object', properties: { done: { type: 'boolean' }, changedFiles: { type: 'array', items: { type: 'string' } }, notes: { type: 'string' }, apiSummary: { type: 'string', description: 'exact new public API for plugin authors' } }, required: ['done', 'changedFiles', 'notes', 'apiSummary'] }
const FINAL = { type: 'object', properties: { tests: { type: 'string' }, coverage: { type: 'string' }, typecheckClean: { type: 'boolean' }, typeTests: { type: 'string' }, build: { type: 'string' }, apiSummary: { type: 'string' }, notes: { type: 'string' } }, required: ['tests', 'coverage', 'typecheckClean', 'typeTests', 'build', 'apiSummary', 'notes'] }
const LENSES = [
  { key: 'runtime-correctness', text: 'Node/Bun HTTP runtime expert: streams/backpressure/abort/error handling, upgrade handshake handoff, close semantics, per-adapter correctness (Node, Bun, Express, Fastify), no leaks.' },
  { key: 'api-compat', text: 'AsterFlow maintainer: additive & backward compatible API, consistency with Plugin/Mixin conventions, class-based API, type safety and inference, docs/README, does it actually unblock compression/static/http-proxy/websocket/helmet plugins?' },
  { key: 'tests', text: 'Test engineer: run everything; 100% line coverage of changed core files, behavior assertions per adapter (real Node http server on port 0 for streaming/upgrade/close where feasible, Bun.serve on port 0), deterministic, existing suite green.' },
]

phase('Research')
const design = await run(`${ctx}\nPHASE: RESEARCH (read-only). Read the code (cite file:line), research how Fastify/Hono/Elysia expose streaming, upgrade and close (cite URLs). Produce a design.`, { label: 'research', phase: 'Research', schema: DESIGN })
phase('Implement')
const impl = await run(`${ctx}\nPHASE: IMPLEMENTATION following this design (improve if flawed, explain):\n${JSON.stringify(design)}\nAdd tests and update READMEs of touched packages. Run checks until green.`, { label: 'implement', phase: 'Implement', schema: REPORT })

phase('Review')
const history = []
let round = 0, stalled = 0, lastKey = ''
while (true) {
  round++
  const reviews = (await parallel(LENSES.map((l) => () => run(`${ctx}\nPHASE: EXPERT REVIEW round ${round}. You are: ${l.text}\nReview the changes (git diff of core/ and packages/ against the state described; read code and RUN checks). Do NOT edit. Score 0-10 (10 = nothing left to fix in your lens), justify with file:line, list every issue with a fix.${history.length ? `\nPrevious round:\n${JSON.stringify(history.at(-1))}` : ''}`, { label: `review:${l.key}:r${round}`, phase: 'Review', schema: REVIEW })))).filter(Boolean)
  const scores = reviews.map((r) => r.score)
  const issues = reviews.flatMap((r) => r.issues)
  log(`round ${round}: ${scores.join('/')} — ${issues.length} issues`)
  history.push({ round, scores, issues })
  if (reviews.length === LENSES.length && scores.every((s) => s === 10)) break
  const key = issues.filter((i) => i.severity !== 'minor').map((i) => `${i.file}:${i.problem.slice(0, 60)}`).sort().join('|')
  stalled = key && key === lastKey ? stalled + 1 : 0
  lastKey = key
  if (stalled >= 2 || round >= 6) return { status: 'escalate', round, history, impl }
  await run(`${ctx}\nPHASE: FIX round ${round}. Address EVERY issue (or justify with evidence). Keep everything green.\nIssues:\n${JSON.stringify(issues)}`, { label: `fix:r${round}`, phase: 'Review', schema: REPORT })
}
phase('Test')
const final = await run(`${ctx}\nPHASE: EXTENSIVE TESTING: full suite, coverage of changed core files (100% lines), type tests, eslint, build + verify-packages. Fix gaps (allowed paths). Return the exact new public API summary for plugin authors.`, { label: 'test', phase: 'Test', schema: FINAL })
return { status: 'done', rounds: round, final, history: history.map((h) => ({ round: h.round, scores: h.scores })) }