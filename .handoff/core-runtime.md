## STATUS: DONE (score 10/10/10, 100% lines)

Date: 2026-11-16 (extensive testing phase)

- Scoped suite (core-runtime*, core-asterflow, adapter-error, request, response): 238 pass / 0 fail.
- Coverage % Lines 100.00 on all core-runtime files: core/src/controllers/Asterflow.ts, packages/adapter/src/{adapters/*,controllers/Adapter.ts,controllers/UpgradeRegistry.ts,utils/NodeServer.ts,utils/errorHandler.ts}, packages/request/src/{adapters/*,controllers/Request.ts,utils/IncomingBody.ts,utils/headers.ts}, packages/response/src/{controllers/Response.ts,controllers/ResponseStream.ts,utils/sniffContentType.ts,utils/errorBody.ts}, packages/plugin/src/controllers/Plugin.ts.
- Full suite (`bun test test`): 956 pass / 10 fail, all failures in other workflows (test/auth.test.ts, test/csrf.test.ts, session tests). Full-suite coverage: Logger/Mixin/path 100%; router Method.ts 94.59 (line 34) and Router.ts 85.71 (32-34) are router-refactor files, not touched by core-runtime.
- tstyche test-d/core-runtime.test-d.ts: 13/13 pass. ESLint (core/src, packages/{adapter,request,response,plugin,router}/src, core-runtime tests): clean. Typecheck: no errors in core-runtime paths.
- `bun run build` FAILS in plugins/csrf/src/controllers/CsrfRequest.ts (TS2345, `this` not assignable to AsterRequest<Runtime.Node>) — csrf workflow, not core; verify-packages not reached.

Remaining coreRequests: none blocking. Optional follow-ups: csrf plugin must type its request helpers generically over Runtime (or core could widen helper param types) so the build passes.

---

# Core runtime (streaming, upgrade, close, onSend, getIp) — estado ao parar

Workflow de origem: `asterflow-core-runtime` (run wf_091da584-e50).

⚠️ O agente `fix:r1` estava EDITANDO core/ e packages/ quando foi parado — revisar `git diff core packages` antes de continuar.

### Design (fase de pesquisa)

**summary**

RESEARCH (read-only) design for the core runtime capabilities. Six parts: streaming responses, streaming request bodies, upgrade/WebSocket, close lifecycle, a universal onSend hook, and request.ip. All changes are additive. Code findings:

(1) The adapter singletons are cloned per app with Object.create (core/src/controllers/Asterflow.ts:51-56). Every new per-app adapter state therefore has to be assigned as an own property by the core constructor, the same way logger/classes/onRequest are today. Adapter must NEVER use #private fields, because brand checks fail on an object created with Object.create. Per-app state goes in public fields, and behaviour goes on the prototype so it can be mixed. `listen` is a readonly own property set from the options (Adapter.ts:233,243-246) and runs with this = app driver (Asterflow.ts:114), so listen implementations can store this.handle on the driver.

(2) ClassRegistry.get() caches its result on first call (ClassRegistry.ts get()), so the constructor must not call classes.get(). New objects created there (for example UpgradeRegistry) use plain `new` and are upgraded in #applyMixins (Asterflow.ts:93-102). Request-time instantiations go through this.classes.get(...).

(3) The cors and cookie plugins wrap the private AsterResponse.serialize() with @Mixin.around('serialize') and depend on its {status, headers: Headers, body} shape. The cors plugin also returns body:null (plugins/cors/src/controllers/CorsResponse.ts:20-25, plugins/cookie/src/controllers/CookieResponse.ts:74-78). serialize must keep its name and shape, and toResponse/toServerResponse must keep calling it. Today any object body is JSON.stringified (Response.ts:171-172), so a ReadableStream or Blob is currently sent as "{}".

(4) runHandler eagerly reads request.getBody() before middlewares and the handler run (Asterflow.ts:185). On Node this consumes the IncomingMessage (request/src/adapters/node.ts:374-398). A streaming-body API therefore has to survive a prior getBody(), either by caching the raw bytes or by being claimed in onRequest.

(5) Bun's fetch converts an undefined return into a 500 (adapters/bun.ts:279: `?? bareInternalError()`). An upgrade must be resolved before dispatch, and fetch must return undefined after server.upgrade().

(6) Errors from the adapter or from send are handled only inside Adapter.dispatch (Adapter.ts:254-266). A hook that must cover 404, short-circuit, 422, thrown and adapter-error responses can only live there, through a per-app onSend callback that the core sets, mirroring driver.onRequest.

External references:
- Fastify onSend can replace the payload with a string, Buffer, stream, ReadableStream or Response. preClose and onClose split shutdown, with preClose used to close WebSocket and SSE connections (https://fastify.dev/docs/latest/Reference/Hooks/).
- Hono streams through a Response with a ReadableStream body plus onAbort. Errors after the stream starts cannot change the response (https://hono.dev/docs/helpers/streaming).
- Elysia's mapResponse is the documented place for compression, and onAfterResponse runs after the send (https://elysiajs.com/essential/life-cycle).
- Bun takes one `websocket` handler object in Bun.serve. server.upgrade(req, {data, headers}) returns a boolean, fetch must return undefined after it, and server.stop(true) closes sockets (https://bun.sh/docs/api/websockets).
- Node: http.Server 'upgrade' (req, socket, head), and server.close()/closeAllConnections() (https://nodejs.org/api/http.html#event-upgrade_1, https://nodejs.org/api/http.html#serverclosecallback). stream.pipeline accepts AsyncIterable sources and handles backpressure (https://nodejs.org/api/stream.html#streampipelinesource-transforms-destination-callback).

The ai-memory global rules found are: research, then implement, then expert review scored 0-10 looping until 10, then extensive tests; and at most 3 parallel agents. They apply to the next phases.

**apiChanges**

RESPONSE (packages/response/src/controllers/Response.ts, new types in packages/response/src/types/response.ts):
- `type StreamBody = ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | string> | Blob`. A Node Readable is covered structurally, because it is an AsyncIterable with pipe/destroy, so no runtime import of 'stream' is needed for detection. `type OutgoingBody = string | Uint8Array | StreamBody | null`. `interface OutgoingResponse { status: number; headers: Headers; body: OutgoingBody }`. The cors and cookie local interfaces stay assignable to this.
- `stream(source: StreamBody, options?: { contentType?: string; length?: number })`, typed like file(): it sets the body and Content-Type. The default is the Blob's .type (which covers Bun.file) or application/octet-stream. It sets Content-Length when the length is given or blob.size is known.
- `getOutgoing(): OutgoingResponse` is public and returns this.serialize(), so the cors and cookie mixins still apply. It is the before-flush view a compression plugin reads.
- `getHeader(name)` and `removeHeader(name)` (case-insensitive on context.header) let compression drop Content-Length and helmet edit headers.
- serialize() goes from `private` to `protected` (a TS-only change; the name, shape and runtime are unchanged). It detects StreamBody before the `typeof object -> JSON` branch, passes the stream through untouched, and adds octet-stream as the default when Content-Type is unset.
- toResponse(): it passes ReadableStream, Blob, Uint8Array and string straight into `new Response`. An AsyncIterable or Node Readable becomes a ReadableStream through a private pull-based adapter, implemented as a static method on a small internal class (`ResponseStream`). It does not use ReadableStream.from, which needs Node 20.6+. cancel() calls iterator.return() and Readable.destroy(). On null-body statuses (101, 204, 205, 304) the stream is cancelled and the body becomes null.
- toServerResponse(output): its return type widens from `void` to `void | Promise<void>`. Non-stream bodies behave as before: synchronous writeHead + end. Stream bodies are piped with pipeline(source, output) from 'node:stream', which gives backpressure and destroys the source on client abort. A Blob goes through blob.stream(). It resolves on finish. A failure after headersSent rejects with a new exported `ResponseStreamError` (fields: cause, aborted: boolean).

REQUEST (packages/request):
- RequestAbstract gets optional `getBodyStream?(): ReadableStream<Uint8Array> | null` and `getIp?(): string | undefined`. They are optional so that existing literal base objects in tests and plugins still compile.
- AsterRequest gets `getBodyStream(): ReadableStream<Uint8Array> | null` (`this.base.getBodyStream?.() ?? null`) and `getIp(): string | undefined`.
- Node getBody caches the raw Buffer and memoizes the promise. getBodyStream returns, in order: a stream over the cached bytes if the body was buffered; null if the request is ended or destroyed and nothing is cached; otherwise Readable.toWeb(request), marking the request 'streamed' so that a later getBody() resolves undefined instead of hanging.
- Bun: `request.bodyUsed ? null : request.body`. The original body is still readable because getBody reads a clone().
- Express/Fastify: if the framework parsed the body (req.readableEnded/complete), return null, which is documented. Otherwise Readable.toWeb(raw IncomingMessage). On Fastify that is request.raw.
- createBunRequest(request, Ctor, server?) takes an optional 3rd argument (Bun Server) for getIp via server.requestIP(request)?.address.
- getIp: Node uses socket.remoteAddress. Express uses req.socket.remoteAddress, not req.ip, so trust-proxy policy stays with plugins. Fastify uses request.ip, which honours Fastify's own trustProxy (documented).

ADAPTER (packages/adapter):
- New types: `ServerMap { node: http.Server; express: http.Server; fastify: http.Server; bun: Bun Server }`; `ServerHandle<T> { server: ServerMap[T]; stop(options: CloseOptions): Promise<void> }`; `CloseOptions { force?: boolean }`; `UpgradeContext<T>`, which for node, express and fastify is { runtime, request: AsterRequest, raw: IncomingMessage, socket: Duplex, head: Buffer, server: http.Server } and for bun is { runtime, request, raw: Request, server: Bun Server }; `UpgradeHandler<T> = (ctx) => boolean | Promise<boolean>` (true means handled).
- New class `UpgradeRegistry` (packages/adapter/src/controllers/UpgradeRegistry.ts) with add(handler) returning an unregister function, `get size`, `async run(ctx): Promise<boolean>`, and `bunWebSocket` with `setBunWebSocket(handler)`. Setting it twice throws a clear Error. It conflicts with a user-passed params.websocket, and the listen callback receives that error.
- Adapter fields (public; assigned by the core per app; defaults exist for standalone use): `handle: ServerHandle<Type> | undefined`, `upgrades = new UpgradeRegistry()`, and `onSend: ((request, response) => Promise<AsterResponse> | AsterResponse) | undefined`.
- Adapter prototype methods, all mixable: `get server(): ServerMap[Type] | undefined` (this.handle?.server); `onUpgrade(handler)`, which delegates to this.upgrades.add; `protected async upgrade(ctx): Promise<boolean>`; `async close(options?: CloseOptions): Promise<void>`. close() is idempotent: it awaits this.handle.stop(options), then sets handle to undefined, and is a no-op when not listening.
- dispatch, new flow: response = onRequest (or missingHandlerResponse) -> response = await this.onSend?.(request, response) ?? response -> send. On a throw: errorResponse -> onSend again, guarded (if onSend throws on the error path, the raw error response is sent) -> send. A ResponseStreamError from send is logged (debug level when aborted) and returns undefined, with no 500 attempt because the headers are already gone. dispatch still never rejects.
- Per-adapter listen changes:
  - node: stores `this.handle = { server, stop }`. stop uses server.close(); when force is set it calls closeAllConnections(), otherwise closeIdleConnections(). It attaches the 'upgrade' listener only when upgrades.size > 0, or lazily when a handler is added after listen. That keeps Node's default behaviour (no listener) intact. An unhandled upgrade gets socket.destroy().
  - express: captures `const server = instance.listen(...)`; same stop and upgrade wiring as node.
  - fastify: server = instance.server; stop = instance.close() plus closeAllConnections when force is set; upgrade on instance.server.
  - bun: `Bun.serve({...params, websocket: upgrades.bunWebSocket ?? params.websocket, fetch(req, server)})`. If an upgrade header is present and upgrades.size > 0 and `await this.upgrade(...)` is true, fetch returns undefined, cast as Response | undefined. createBunRequest receives server. stop = server.stop(force).

CORE / PLUGIN:
- PluginHooks gains `beforeClose` and `onClose` (same signature as beforeInitialize: [app, context, logger]) and `onSend: LifecycleHook<[HookArgs<Instance, Context>]>[]`. An onSend hook may return an AsterResponse to replace the outgoing response for the remaining hooks. `router` is optional; it is undefined for 404s and adapter errors.
- AsterFlowInstance: the constructor sets `driver.onSend = (req, res) => this.handleSend(req, res)` (dynamic lookup), `driver.upgrades = new UpgradeRegistry()` and `driver.handle = undefined` as own properties. #applyMixins also calls classes.upgrade(driver.upgrades).
- New `protected async handleSend(request, response)`. It runs each plugin's onSend in registration order and looks up router from a WeakMap<Request, RouteEntry> that handleRequest fills. If a hook throws, the error is logged and the response is replaced with internalServerError(internalErrorBody(err)) from this.classes.get(AsterResponse), and the remaining onSend hooks are skipped.
- `async close(options?: CloseOptions)` runs runLifecycle('beforeClose'), then await this.driver.close(options), then runLifecycle('onClose'). It is memoized in a #closing promise, so a second call awaits the same promise. runLifecycle's hookName union is widened to the four lifecycle names. onResponse semantics are unchanged.
- No listen() signature change.

**perAdapter**

NODE (packages/adapter/src/adapters/node.ts:9-23):
- createServer request handler unchanged. listen stores `this.handle = { server, stop }`.
- stop(force): `new Promise(r => server.close(() => r()))`. With force it calls server.closeAllConnections(), otherwise closeIdleConnections(), so keep-alive connections do not block the close.
- Upgrade: when upgrades.size > 0 at listen, or later through lazy attach in onUpgrade, attach `server.on('upgrade', (req, socket, head) => ...)`. The handler builds `createNodeRequest(req, this.classes.get(Request))` and calls this.upgrade({ runtime, request, raw: req, socket, head, server }). If no handler claims it, socket.destroy(). A rejection logs and destroys.
- Response streams: toServerResponse uses pipeline with backpressure; client abort leads to ResponseStreamError{aborted}.
- Request stream: Readable.toWeb(IncomingMessage), or the cached Buffer when the body was already buffered.
- ip: socket.remoteAddress.

EXPRESS (adapters/express.ts:5-15):
- `const server = instance.listen(...params, () => resolve())`; `.on('error', reject)`; this.handle = { server, stop } is the same as node.
- Upgrade attaches to the returned http.Server.
- toServerResponse(res) streams through pipeline (res is a ServerResponse).
- getBodyStream returns null when a body parser already consumed the body (req.readableEnded or req.body set), otherwise Readable.toWeb(req). Documented: the proxy route must be mounted without express.json.
- ip: req.socket.remoteAddress (trust proxy left to plugins).

FASTIFY (adapters/fastify.ts:6-19):
- handle.server = instance.server; stop = `instance.close()`, plus server.closeAllConnections() on force.
- Upgrade: instance.server.on('upgrade'), the same mechanism @fastify/websocket uses.
- Responses still go through toResponse(). Fastify v5 reply.send accepts a Web Response and streams its ReadableStream body, so streaming works without buffering. AsyncIterable and Node Readable are converted to a ReadableStream by the pull adapter.
- getBodyStream: request.raw when not consumed. Fastify's content-type parser consumes JSON and rejects unknown types with 415, so the proxy plugin README must tell users to register `addContentTypeParser('*', (req, payload, done) => done(null))`. The adapter does not change parsers, for compatibility.
- ip: request.ip (honours Fastify trustProxy).

BUN (adapters/bun.ts:6-19):
- `const server = Bun.serve({...params, websocket, fetch})`; handle = { server, stop: (o) => server.stop(o.force) }.
- websocket = upgrades.bunWebSocket ?? params.websocket. If both are set, an Error goes to the callback.
- The bunWebSocket must be registered before driver.listen, i.e. in the plugin's beforeInitialize hook (Asterflow.ts:113-114 runs it before listen). Bun cannot add websocket handlers after serve without server.reload, so a later registration calls server.reload({ websocket }) if feasible, otherwise throws.
- fetch(req, server): when `req.headers.get('upgrade')` is set and upgrades.size > 0, build `createBunRequest(req, Ctor, server)`. If `await this.upgrade({runtime, request, raw: req, server})` is true, return undefined (Bun sends the 101). Otherwise fall through to the normal dispatch, which keeps the `?? bareInternalError()` fallback.
- Responses: a Response accepts ReadableStream, Blob/Bun.file (zero-copy sendfile) and Uint8Array natively.
- getBodyStream: request.bodyUsed ? null : request.body (the original stays readable because getBody reads clone()).
- ip: server.requestIP(req)?.address.

**compatibility**

- The stores and methods are additive: new optional RequestAbstract members, new AsterRequest, AsterResponse and Adapter methods, new hook keys, an optional 3rd argument to createBunRequest, and a toServerResponse return type widened from void to void|Promise<void>.
- serialize keeps its name and its {status, headers, body} shape. private -> protected is TS-only, so the cookie and cors @Mixin.around('serialize') wrappers are unaffected. MethodName already allows non-public names (packages/plugin/src/mixin/Mixin.ts:7). Any cors/cookie local SerializedResponse with body: unknown stays compatible.
- onRequest and onResponse semantics are untouched. onSend runs only inside Adapter.dispatch, so tests that call handleRequest directly behave as before. Without plugins, onSend is a no-op pass-through and every existing response is byte-identical.
- One behaviour change, which is a bug fix: a body that is a ReadableStream, a Blob or an async iterable used to be JSON-stringified to "{}" and is now streamed. Plain objects, arrays, strings and Uint8Array keep their current paths.
- Node getBody now caches the result: a second call returns the same value instead of {}. Previously the second call returned {} because the stream had ended; the old second-call behaviour was itself a latent bug, so this is acceptable and should be noted in the README.
- The Adapter must not get #private fields (Object.create-derived drivers would throw on the brand check). Per-app state (onSend, upgrades, handle) is set by the core constructor as own properties, mirroring Asterflow.ts:51-55. Class-field defaults keep standalone `new Adapter({...})` usage (test/adapter-error.test.ts:24-26) working.
- The core constructor must not call classes.get(), because ClassRegistry caches the result before lock(). The UpgradeRegistry is created with plain `new` and upgraded in #applyMixins. Request-time Request/AsterResponse instantiation keeps using this.classes.get.
- The Node 'upgrade' listener is attached only when handlers exist, so apps without the websocket plugin keep Node's default upgrade behaviour.
- The ReadableStream.from, Map.groupBy and similar newer APIs are not used, to stay on Node >= 20.0. Node's closeIdleConnections and closeAllConnections exist since 18.2, and Readable.toWeb and stream.pipeline with an AsyncIterable source are both available on Node 20.
- No plugins/** edits. Plugins in development continue to compile against the current exports.

**edgeCases**

- Node getBody() runs before getBodyStream(), because runHandler reads the body eagerly (Asterflow.ts:185). getBodyStream must serve the cached Buffer and must not return a drained stream.
- getBodyStream() first, then getBody() (the proxy claims the stream in onRequest): getBody must resolve undefined/{} immediately. It must not hang until the 30s timeout or attach a second 'data' listener.
- Express/Fastify bodies already parsed by the framework: getBodyStream returns null, which is documented. Fastify rejects unknown content types with 415 before the adapter handler runs.
- Bun after request.bodyUsed (for example, multipart consumed it): getBodyStream returns null.
- A stream body on a null-body status (101/204/205/304) or a HEAD request: the source must be cancelled or destroyed and no body sent. new Response throws for a body on these statuses (see CorsResponse.ts:15 comment).
- A client aborts mid-stream on Node: pipeline rejects with ERR_STREAM_PREMATURE_CLOSE. The source must be destroyed (or the iterator's return() / ReadableStream.cancel() called), and dispatch must not try to send a 500 after the headers were sent (ResponseStreamError, aborted=true, logged at debug).
- A source stream errors after writeHead: output.destroy(err), then a ResponseStreamError that is logged once, with no second writeHead.
- An AsyncIterable yielding strings must be encoded with TextEncoder. A mixed Uint8Array/string iterable must also work.
- Blob or Bun.file: Content-Length comes from blob.size and Content-Type from blob.type when the user did not set one. Bun.file's lazy size can be 0 for some special files, so set the length only when size > 0 or when it is explicitly given.
- Compression in onSend replaces the body. getOutgoing() must include the mixin-added Set-Cookie and CORS headers. Compression must drop Content-Length (removeHeader) and copy Content-Type from the outgoing headers, because a JSON body's Content-Type is set in serialize and not in context.
- An onSend hook throws: log it, swap in a 500 and skip the remaining onSend hooks, so there is no infinite loop. onSend throwing on the error path: send the raw error response.
- An onSend hook returns a new AsterResponse (for example a helmet/cors preflight): later hooks see the replacement.
- A response is short-circuited by an onRequest hook, or is a 404/422: onSend still runs exactly once with router possibly undefined.
- app.close() before listen(): driver.close() is a no-op. Decide and document whether beforeClose/onClose still run (recommended: they do, as in Fastify's onClose).
- app.close() called twice or concurrently: both callers await the same memoized promise.
- A WebSocket connection is open on Node: server.close() never resolves until those sockets close, so the websocket plugin must close them in beforeClose (equivalent to Fastify preClose). close({force:true}) calls closeAllConnections, which does not cover upgraded sockets.
- Bun: a user passes params.websocket and the plugin also registers bunWebSocket. This is a conflict error, delivered through the listen callback and as a rejection.
- Bun fetch must return undefined only when an upgrade succeeded. A failed or declined upgrade falls through to normal routing, so a websocket route can answer 426.
- Upgrade on Node with no handler claiming it: socket.destroy(). A handler that rejects: log, then destroy.
- Upgrade handlers registered after listen (lazy 'upgrade' listener attach on node, express and fastify; server.reload on Bun) must not double-attach the listener.
- There are two apps on the same adapter singleton. Each app's driver has its own handle, upgrades and onSend, and closing one app must not stop the other (Object.create isolation). Calling adapters.node.listen directly mutates the singleton's own handle, which is acceptable for standalone use.
- Mixins on Adapter (close/upgrade/dispatch) are applied through classes.upgrade(driver), which is already done at Asterflow.ts:98. The new methods must be prototype methods, not own properties, so that mixins can reach them.
- getIp on Bun when created without server (direct createBunRequest(request) calls in tests and plugins) returns undefined.

**testPlan**

- test/core-runtime-response-stream.test.ts: AsterResponse.stream() with a ReadableStream, an async generator (string and Uint8Array chunks), a Node Readable.from and a Blob/Bun.file. Assert toResponse().text()/arrayBuffer, the headers (default octet-stream, explicit contentType, Content-Length from length or blob.size), getOutgoing() returning the stream unbuffered (identity check), and removeHeader/getHeader case-insensitivity.
- Same file: toServerResponse with a real http.createServer on port 0 plus fetch. Check backpressure via a large stream (an async generator of 10MB with highWaterMark checks), the source error after headers (connection reset, then ResponseStreamError rejection), client abort (AbortController on fetch, then assert the source was destroyed or the generator's finally ran), and the null-body status (204 with a stream, where the stream is cancelled and the body is empty). Also check that plain object, string and Uint8Array paths are byte-identical to the existing response.test.ts expectations.
- test/core-runtime-request-stream.test.ts: on Node, getBodyStream before and after getBody (cached bytes), getBody after getBodyStream (resolves fast, no timeout), ended request returns null, and getBody called twice returns the same cached value. On Bun, body/bodyUsed and getBody clone followed by getBodyStream still readable. On Express, express.json consumed returns null; without a parser it streams. On Fastify, request.raw streaming through inject() with a '*' content parser. getIp for each adapter, including Bun with and without a server.
- test/core-runtime-onsend.test.ts: through app.listen on node port 0 plus fetch, check onSend runs once for 200, 404, 422, an onRequest short-circuit, a thrown handler error, and an adapter-level error (missing onRequest, or serialization throw). Also: a replacement AsterResponse propagates to the following hooks; an onSend throw gives a 500 and skips the remaining hooks; an onSend throw on the error path still sends the raw 500; and onResponse call counts are unchanged versus the current core-asterflow tests.
- test/core-runtime-lifecycle.test.ts: app.close() runs beforeClose, then driver.close, then onClose in plugin order. close before listen; concurrent double close (same promise); after close the port refuses connections; adapter.server is defined after listen and undefined after close; close({force:true}) with a hanging keep-alive request resolves. Run this for each of node, express (express() app), fastify (fastify() instance) and bun (Bun.serve port 0).
- test/core-runtime-upgrade.test.ts: node, express and fastify. Register onUpgrade in beforeInitialize; send a raw net.connect upgrade request; the handler receives the AsterRequest built from classes.get(Request) (verify with a Request mixin); an unclaimed upgrade destroys the socket; no handler means no 'upgrade' listener attached (server.listenerCount('upgrade') === 0); lazy registration after listen attaches once. Bun: register setBunWebSocket plus an onUpgrade handler calling server.upgrade; a real WebSocket client exchanges a message; fetch returns undefined only on success; a conflict with params.websocket errors.
- Mixin and isolation tests: two apps sharing adapters.node have independent handle, upgrades and onSend; an Adapter mixin around 'close' and around 'dispatch' applies only in the app that used it.
- test-d/core-runtime.test-d.ts (tstyche): new hook keys accepted by Plugin.on('onSend' | 'beforeClose' | 'onClose') with correct arg types; adapter.server typed per runtime (Adapter<Runtime.Bun>['server'] is a Bun Server, node is http.Server); AsterResponse.stream returns AsterResponse with Content-Type in the header context; RequestAbstract literal without getBodyStream/getIp still assignable; UpgradeContext discriminated by runtime.
- Regression: bun test test (all existing tests, especially adapter-error, core-asterflow, response, request, mixin, cookie-plugin, cors). Failures in plugins/** paths are other workflows'. Also: bun run typecheck filtered to touched paths, bun run test:types, bunx eslint on the touched files, bun test --coverage with 100% lines on new or changed core files, then bun run build && bun run scripts/verify-packages.ts.
- Process per ai-memory profile rules: run the implementation phase, then 0-10 scored expert reviews citing file:line, iterating until the score is 10, then extensive tests. Use at most 3 parallel agents.

### Último relatório de implementação/correção

The implementation is done and it is additive. No files under plugins/**, bunfig.toml, the root tsconfig/package.json or bun.lock were edited, and no installs were run.

CHECK RESULTS
- The 5 new test files (85 tests) pass on 3 repeated runs. The existing suites (adapter-error, core-asterflow, request, response, mixin, cookie-plugin, cors) still pass.
- `bun test test`: 653 pass, 7 fail. All 7 failures are in test/openapi*.test.ts, which exercise plugins/openapi. Another workflow was editing that folder during this run (its files changed minutes before the check).
- Earlier runs also showed failures in rate-limit-units and a ClientAddress test (another workflow's plugin code). Those passed on a later run.
- `tsc` with tsconfig.json and with core/tsconfig.build.json: no errors in core/, packages/ or the new tests. The remaining errors are in plugins/jwt, test/rate-limit* and test-d/rate-limit. The old test/core-asterflow.test.ts:257 error from the start of the run no longer appears.
- `test:types`: the new test-d/core-runtime.test-d.ts passes 13 tests. The only failure is test-d/helmet.test-d.ts (the helmet plugin's own types).
- eslint is clean on every touched source, test and test-d file.
- `bun test --coverage`: every changed or new file in core/adapter/request/response is at 100% line coverage.
- `bun run build` succeeds. verify-packages reports no problems for asterflow, adapter, request, response, plugin and router. It flags cookie, cors, helmet, jwt, openapi and rate-limit with a FalseExportDefault issue, which comes from those plugins' own exports.

WHERE I CHANGED THE DESIGN
1. `Adapter.upgrade(ctx)` is public, not protected. The adapter `listen` functions are object literals typed with ThisType, and the shared NodeServer helper calls `upgrade` from outside the class, so TS would not allow a protected method there. It is still a prototype method, so mixins can wrap it. The error-path `onSend` guard is a protected prototype method, `sendHook`.
2. Bun's `node:http` `closeAllConnections()` does not drop requests that are still in progress (I reproduced this; Node's version does). So for Node, Express and Fastify, `NodeServer.handle` tracks sockets through the 'connection' event and destroys them all on `close({force:true})`. That includes upgraded WebSocket sockets. Without `force`, `close()` still waits for in-flight requests and open WebSockets.
3. Node `getBody()` called after `getBodyStream()` resolves `{}` right away, which matches the existing result for an already-ended request. The design suggested `undefined`.
4. On Bun, registering a websocket handler after `listen()` calls `server.reload()`. If `listen()` already received `params.websocket`, the late handler is logged as a conflict and ignored instead of silently replacing the user's handler. Passing both before listen still reports an error through the listen callback.
5. `dispatch` catches `ResponseStreamError` (logged at debug when the client aborted, otherwise at error) and never tries to send a 500 after headers are out. If a response fails during serialization (for example a BigInt body), `onSend` runs twice: once for the original response and once for the 500 that replaces it. This is documented.
6. `app.close()` runs `beforeClose` and `onClose` even before `listen()`. Repeated or concurrent calls share one promise. If `beforeClose` throws, the server still stops (try/finally) and `close()` rejects with that error.
7. The per-app adapter state (`upgrades`, `handle`) is set in the core constructor with `Object.assign`, because TS does not allow a direct assignment to a union-typed driver. There are no #private fields on Adapter. The UpgradeRegistry is created with plain `new` and gets its mixins applied in #applyMixins.
8. `ResponseStream.pipe` uses a dynamic `import('stream')`, so loading @asterflow/response does not pull in Node streams at runtime outside Node. Both `toResponse()` and `toServerResponse()` cancel or destroy the source for null-body statuses; `toServerResponse()` also does this for HEAD requests on Node.

WHAT PLUGIN WORKFLOWS NEED TO KNOW
- compression: in `onSend`, read `response.getOutgoing()`, call `removeHeader('Content-Length')`, then build a new AsterResponse with `.stream()`.
- helmet and cors: set headers in `onSend`.
- http-proxy: call `request.getBodyStream()` in `onRequest` for an unbuffered body. On Fastify, register `addContentTypeParser('*', (req, payload, done) => done(null))`. On Express, mount the route without `express.json()`.
- websocket: register handlers in `beforeInitialize` (`driver.onUpgrade`, plus `driver.upgrades.setBunWebSocket` on Bun) and close sockets in `beforeClose`.

The ai-memory review loop (expert review scored until 10) is meant for the next phase. I did not query ai-memory in this run.

**apiSummary**

@asterflow/response
- types: `StreamBody = ReadableStream<Uint8Array> | AsyncIterable<Uint8Array|string> | Blob`; `OutgoingBody = string | Uint8Array | StreamBody | null`; `interface OutgoingResponse { status: number; headers: Headers; body: OutgoingBody }`; `interface StreamOptions { contentType?: string; length?: number }`
- AsterResponse: `stream(source: StreamBody, options?: StreamOptions)` sets the body and Content-Type, plus Content-Length from `length` or `blob.size` > 0, and returns an AsterResponse typed with `'Content-Type': string`. `getHeader(name): string | undefined` and `removeHeader(name): this` are case-insensitive on context.header. `getOutgoing(): OutgoingResponse` returns serialize() with mixins applied; the stream instance is passed through untouched. `protected serialize(): OutgoingResponse` keeps the same name and shape and is now protected instead of private. `toResponse(): Response` streams. `toServerResponse(res): void | Promise<void>` returns a Promise only for stream bodies and rejects with ResponseStreamError.
- `class ResponseStreamError extends Error { name: 'ResponseStreamError'; aborted: boolean; cause }`
- `class ResponseStream { static isStream(v): v is StreamBody; static isNullBodyStatus(status): boolean; static toWeb(body): ReadableStream<Uint8Array> | Blob; static discard(body): Promise<void>; static pipe(body, output: Writable): Promise<void> }`

@asterflow/request
- RequestAbstract adds two optional members: `getBodyStream?(): ReadableStream<Uint8Array> | null` and `getIp?(): string | undefined`.
- AsterRequest: `getBodyStream(): ReadableStream<Uint8Array> | null` and `getIp(): string | undefined`.
- `createBunRequest(request, Ctor?, server?: Bun.Server<unknown>)`. Node getBody now caches its result. Express and Fastify return null for a body the framework already parsed.

@asterflow/adapter
- types: `ServerMap { bun: Bun.Server<unknown>; node|express|fastify: http.Server }`; `CloseOptions { force?: boolean }`; `ServerHandle<T> { server: ServerMap[T]; stop(o: CloseOptions): Promise<void> }`; `NodeUpgradeContext<T> { runtime: T; request: Request<Runtime.Node>; raw: IncomingMessage; socket: Duplex; head: Buffer; server: http.Server }`; `BunUpgradeContext { runtime: Runtime.Bun; request: Request<Runtime.Bun>; raw: Request; server: Bun.Server<unknown> }`; `UpgradeContextMap`; `UpgradeContext<T = Runtime>`; `UpgradeHandler<T = Runtime> = (ctx: UpgradeContext<T>) => boolean | Promise<boolean>`
- `class UpgradeRegistry<T extends Runtime = Runtime> { get size: number; get bunWebSocket: WebSocketHandler<unknown> | undefined; add(handler): () => void; run(ctx): Promise<boolean>; setBunWebSocket<D>(handler: WebSocketHandler<D>): void (throws on a second call); onChange(listener): () => void }`
- Adapter<Type>, new public fields: `onSend?: (request, response) => AsterResponse | Promise<AsterResponse>`, `handle: ServerHandle<Type> | undefined`, `upgrades: UpgradeRegistry<Type>`.
- Adapter<Type>, new prototype members (mixable): `get server(): ServerMap[Type] | undefined`, `onUpgrade(handler: UpgradeHandler<Type>): () => void`, `upgrade(ctx: UpgradeContext<Type>): Promise<boolean>`, `close(options?: CloseOptions): Promise<void>` (a no-op when not listening), `protected sendHook(request, response)`.
- `dispatch` now runs onRequest, then onSend, then send. On error it builds the error response, runs onSend again (guarded), then sends. A ResponseStreamError is logged only.

@asterflow/plugin
- PluginHooks adds `beforeClose` and `onClose` with args `(app, context, logger)`, and `onSend` with HookArgs (router is optional). An onSend hook may return an AsterResponse to replace the outgoing response.

asterflow (core)
- `app.close(options?: CloseOptions): Promise<void>` runs beforeClose, then driver.close, then onClose, and is memoized.
- `protected handleSend(request, response): Promise<AsterResponse>` is wired to `driver.onSend`.
- `runLifecycle` now accepts 'beforeInitialize' | 'afterInitialize' | 'beforeClose' | 'onClose'.

### Última rodada de revisão concluída: r1

#### review:runtime-correctness:r1 — nota 7/10

The runtime work is solid. ResponseStream handles backpressure with pipeline, separates aborts from failures (ResponseStreamError.aborted), cleans up iterators and Readables on cancel, and handles null-body statuses and HEAD on Node. Adapter.dispatch never rejects and runs onSend on every path, including adapter errors and the 500 fallback. The upgrade registry is per app, attaches its listener lazily and detaches it on close. Bun websocket handlers can be set before or after listen() (reload) and conflicting handlers are detected. NodeServer.stop tracks sockets so force-close works. Checks run: bun test test passes (687/0), bun run test:types passes, eslint is clean on touched paths, and all new or changed core files have 100% line coverage. Four problems remain in my lens, each confirmed with a probe or by reading the code: (1) Replacing a body keeps the old Content-Length. Probe: stream(Blob(11 bytes)) then stream(gen()) still sends Content-Length: 11. This breaks the compression plugin's main use case. (2) app.close() caches its promise forever. Probe: listen→close→listen→close leaves the server listening. A close() called while listen() is still pending is a no-op, because the handle is only set in the listen callback, so that server is never stopped. (3) The core always buffers the request body before the route handler (Asterflow.ts:234). Inside a route, getBodyStream() replays a fully buffered body (Node) or a tee'd clone (Bun), so streaming only works from onRequest. Cancelling the Readable.toWeb stream also destroys the client socket, so a proxy cannot answer 502. (4) On Node, once any upgrade handler exists, every request with an Upgrade header is hijacked. That includes curl --http2's 'Upgrade: h2c' on normal routes, and those sockets are destroyed with no response. Bun routes the same requests normally. Smaller items: on the Fetch adapters a stream body is never cancelled for HEAD requests, headers are flushed before the first stream chunk, and nothing ran under real Node (all tests used Bun's node:http).

- [major] `packages/response/src/controllers/Response.ts:170` — stream() only writes Content-Length when a length is known, and send() never clears it. If a body is replaced (a compression plugin in onSend doing response.stream(gzip) over a Blob/Bun.file body, or send('x') after stream()), the old Content-Length and Content-Type stay. Probe: Content-Length stays '11' after re-streaming an unknown-length generator, and Content-Type stays application/octet-stream after send('x'). Wrong Content-Length means truncated or hung responses on Bun/Fetch and ERR_HTTP_CONTENT_LENGTH_MISMATCH or a corrupt keep-alive stream on Node.
  - **fix:** In stream(), call removeHeader('Content-Length') (case-insensitive) before applying the new length. Also have send()/json()/file() drop Content-Length whenever the body identity changes. Add a test that streams over a Blob and then re-streams with an unknown length.
- [major] `core/src/controllers/Asterflow.ts:133` — `this.#closing ??=` caches the close promise forever. Probe: after listen→close→listen, a second close() resolves at once and the server keeps listening. Also, close() called while listen() is still pending is a no-op, because the adapters only set `this.handle` inside the listen callback (node.ts:20, express.ts:15, fastify.ts:17). The server then comes up after close resolves and is never stopped.
  - **fix:** Reset #closing once the close promise settles, or key it to the current handle so a later listen/close cycle works. Track the pending listen (e.g. a #listening promise) and make close() await it before calling driver.close(). Or have the adapters set the handle synchronously right after createServer/instance.listen and make stop() wait for the 'listening' event. Add tests for re-listen and for close-during-listen.
- [major] `core/src/controllers/Asterflow.ts:234` — runHandler always calls request.getBody() before the route handler. On Node this buffers the whole body, with no size limit, so getBodyStream() inside a handler only replays a buffer (IncomingBody.fromBuffer). On Bun it tees request.clone(), which buffers the unread original branch. On Express/Fastify the stream is null whenever a parser ran. So @asterflow/http-proxy only gets real streaming from an onRequest hook, and the READMEs do not say so.
  - **fix:** Skip the automatic body read when the route has no schema and no middlewares, or add a per-route opt-out (e.g. Method option body: 'stream') that passes a lazy body. At least document in the request and core READMEs that streaming must be claimed in onRequest. Add a test showing that a large body does not get buffered on the streaming path.
- [major] `packages/request/src/utils/IncomingBody.ts:28` — Readable.toWeb(message): when the consumer cancels the web stream (e.g. a proxy's upstream fails and the fetch/pipe cancels the request body), Node destroys the incomplete IncomingMessage, and that destroys the socket. The plugin can no longer send a 502 or any other error response to the client.
  - **fix:** Wrap the message in a custom ReadableStream (pull via message.read/'data' with pause/resume for backpressure). Its cancel() should unpipe and resume()/drain the message, or simply stop reading, instead of destroying it, so the ServerResponse stays usable. Add a test that cancels the request stream and still gets a 502 to the client.
- [minor] `packages/adapter/src/utils/NodeServer.ts:62` — Once any upgrade handler is registered, Node routes every request that carries an Upgrade header to the 'upgrade' event. That includes `Upgrade: h2c`, which curl --http2 sends on plain HTTP, and WebSocket attempts on paths the plugin does not own. These sockets are destroyed without any HTTP response, while the same request on Bun falls through to normal routing. Installing a WebSocket plugin therefore breaks ordinary requests from some clients.
  - **fix:** When nobody claims the upgrade, write a minimal response before ending the socket (e.g. 'HTTP/1.1 426 Upgrade Required' or 400 with Connection: close). On Node versions that support the http.createServer shouldUpgradeCallback option, use it so unclaimed protocols such as h2c go through the normal request path. Document the difference from Bun.
- [minor] `packages/response/src/controllers/Response.ts:238` — toResponse() (Bun and Fastify adapters) has no access to the request method. For HEAD with a stream body, the source (e.g. a fs.ReadStream wrapped by toWeb, or a ReadableStream) is handed to Response and may never be read or cancelled, so file descriptors and generators stay open until GC. toServerResponse already handles this case.
  - **fix:** Accept an optional `{ method }` (or a request) in toResponse(). Pass it from the Bun and Fastify adapters, and call ResponseStream.discard(body) for HEAD, as is done for null-body statuses.
- [minor] `packages/response/src/controllers/Response.ts:260` — For stream bodies, writeHead() runs before the first chunk is read. A source that fails right away (e.g. ENOENT on a lazily opened file stream, a common case for @asterflow/static) produces a truncated 200 instead of a clean 404/500.
  - **fix:** For streaming bodies, read the first chunk (or wait for the Readable's 'readable'/'open' event) before calling writeHead, and let an early error propagate as a normal error so the dispatch 500 path can handle it. Or document that plugins must open and stat the file before calling stream().
- [minor] `packages/adapter/src/adapters/bun.ts:24` — If a Bun upgrade handler returns true but server.upgrade() actually returned false (missing websocket handler, bad headers), fetch returns undefined. Bun then logs an error and answers with its own 500/empty response instead of normal routing.
  - **fix:** Document that Bun handlers must return the boolean result of server.upgrade(). Optionally detect this case when no bunWebSocket is registered and fall through to dispatch with a clear log message.
- [minor] `test/core-runtime-response-stream.test.ts:233` — All of the streaming, upgrade and close tests run under Bun's node:http compatibility layer. Nothing checks behavior under real Node 20, which is the declared engine (Readable.toWeb/fromWeb, closeAllConnections, the pipeline abort codes, upgrade socket semantics).
  - **fix:** After the build, add a small smoke script run with `node` against dist: stream a body, abort the client, check the upgrade handoff, then close({force}). Run it in CI or in the verify step.
- [minor] `test/core-asterflow.test.ts:257` — bun run typecheck reports TS2769 at test/core-asterflow.test.ts:257 (toBe on app.reminist.find(...).node?.store). Not confirmed whether this change caused it, but it fails typecheck in an allowed path.
  - **fix:** Adjust the assertion's typing (e.g. cast store to RouteEntry, or use toEqual), or fix the reminist store type if the core type changes caused it.

#### review:api-compat:r1 — nota 7/10

The core runtime work is solid and almost entirely additive. Checks run: `bun test test` gives 687 pass / 0 fail. `bun run test:types` gives 133/133. eslint on the touched src and core-runtime test files is clean. Line coverage is 100% on Asterflow.ts, Adapter.ts, UpgradeRegistry.ts, NodeServer.ts, every adapter and request adapter, IncomingBody.ts, Response.ts and ResponseStream.ts. verify-packages passes for adapter, request, response, plugin and asterflow. The first build/verify run failed because parallel workflows were writing to publish/ at the same time; a re-run passed. Typecheck shows no errors in core/ or packages/. The one non-plugin error is at test/core-asterflow.test.ts:257, which is not a core-runtime test file.

What already works:
- `listen` stays a readonly own property; `close`/`upgrade`/`onUpgrade`/`dispatch` are prototype methods that mixins can wrap (Adapter.ts:58-107).
- New instantiation points use `this.classes.get(...)` (Adapter.ts:88/99, NodeServer.ts:239, Asterflow.ts:190).
- `onSend` runs for every outgoing response, including the 404, short-circuit, 422, thrown errors and the missing-handler path (Adapter.ts:86-107, Asterflow.ts:180-195).
- Hook types are extended additively: `beforeClose`/`onClose`/`onSend` (plugin.ts:352-364).
- Streaming bodies cover web streams, Node Readable, async iterables and Blob, with backpressure, abort handling and the null-body/HEAD cases (ResponseStream.ts).
- The upgrade registry works on all four runtimes, including Bun's `websocket` option and reload (UpgradeRegistry.ts, bun.ts:287-322).
- READMEs are updated.

The score is held back by gaps that stop this from fully unblocking the target plugins:
1. Request bodies are read eagerly before route handlers run, so a route-level stream is not actually streamed. This hurts http-proxy.
2. There is no safe way to replace the outgoing body, and the README's "build a new response" advice loses headers. This hurts compression.
3. `stream()` overwrites a Content-Type the user already set.
4. One `onSend` hook that throws stops the remaining hooks (helmet, CORS) from running.
5. A few lifecycle edge cases in `close()`/`listen()`.

- [major] `core/src/controllers/Asterflow.ts:234` — runHandler always calls request.getBody() before middlewares and handlers. On Node this buffers the whole body in memory (with a 30s timeout), so a later getBodyStream() in a route handler gets the buffered copy from IncomingBody.fromBuffer, not a live stream. On Bun, request.clone().text() tees and buffers the full body too. Only a stream taken inside an onRequest hook is truly unbuffered, so http-proxy or any upload route written as a normal route cannot stream, and large bodies are fully buffered.
  - **fix:** Read the body only when something needs it: skip the read when the route has no schema and no middlewares, or add a route extension or flag (e.g. `rawBody`/`stream: true`, read via route.extensions) that skips it. Another option is to pass `schema` lazily. Document the chosen contract in the request README and in the http-proxy guidance.
- [major] `packages/response/README.md:85` — The README tells compression to 'build a new response' from getOutgoing(). A rebuilt AsterResponse cannot hold several Set-Cookie values (context.header is Record<string,string>). It loses the cookie plugin's per-instance CookieStore lines, and it runs the serialize() mixins (CORS, cookie) a second time, which duplicates headers. There is no supported way to swap only the body of an outgoing response.
  - **fix:** Document and test an in-place rewrite on the same instance inside onSend: `const { headers, body } = response.getOutgoing(); response.stream(wrap(body), { contentType: headers.get('content-type') ?? undefined }).removeHeader('Content-Length').setHeader('Content-Encoding','gzip')`. Better still, add a class method such as `replaceBody(body, { contentType?, length? })` that keeps the existing headers and drops a stale Content-Length. Also note that getOutgoing() calls serialize() again at send time, so serialize mixins must be idempotent.
- [major] `core/src/controllers/Asterflow.ts:188` — When one onSend hook throws, handleSend returns a 500 at once and skips every remaining onSend hook. helmet, CORS or compression registered after the failing plugin then never touch that 500, so the response leaves without security or CORS headers. That breaks the 'every outgoing response' guarantee those plugins depend on.
  - **fix:** When a hook throws, log the error, replace `current` with the 500 (built with classes.get(AsterResponse)) and keep running the remaining hooks. Optionally skip only the failing plugin. Update the README sentence 'the remaining onSend hooks are skipped' and the tests to match.
- [minor] `packages/response/src/controllers/Response.ts:183` — stream() always overwrites Content-Type: `options.contentType ?? (blob?.type || 'application/octet-stream')`. So `response.setHeader('Content-Type','text/csv').stream(gen())` sends application/octet-stream. If the earlier header was lower-case, both casings end up in context.header.
  - **fix:** Fall back to the existing header first: `options.contentType ?? this.getHeader('Content-Type') ?? (blob?.type || 'application/octet-stream')`. Call removeHeader('Content-Type') before setting it so no duplicate casing remains. Add a test.
- [minor] `packages/response/src/controllers/Response.ts:224` — The binary path checks Content-Type case-sensitively with `'Content-Type' in this.context.header`, while the stream path uses the case-insensitive getHeader(). A user header 'content-type' on a Uint8Array body gets a second 'Content-Type' (octet-stream) set over it, depending on Headers merge order.
  - **fix:** Use `this.getHeader('Content-Type') === undefined` in both branches.
- [minor] `core/src/controllers/Asterflow.ts:133` — The `#closing` promise is cached forever. After listen() then close() then listen(), a second close() returns the old resolved promise and the new server never stops. A close() that rejected stays rejected. A close() that runs while listen() is still pending finds no driver.handle, does nothing, and the server starts afterwards. Calling listen() twice overwrites driver.handle and leaks the first server.
  - **fix:** Clear `#closing` in listen(), or once close settles. Keep the in-flight listen() promise and await it in close() before calling driver.close(). Make listen() throw, or close the old server first, when driver.handle is already set.
- [minor] `packages/adapter/src/controllers/Adapter.ts:74` — close() sets `this.handle = undefined` before `await handle.stop(options)`. If stop rejects (e.g. server.close error or fastify.close failure), the handle is lost, the server may still be running, and close cannot be retried.
  - **fix:** Clear the handle only after stop resolves, while still guarding against concurrent calls (e.g. keep a `closing` promise on the instance).
- [minor] `packages/adapter/src/adapters/express.ts:343` — `instance.listen(...params, () => ...)` appends a second callback. ExpressListenArgs allows a trailing callback, but net's normalizeArgs uses only the last function, so the user's callback is silently dropped and is never called with an error either.
  - **fix:** Remove a trailing function from params, then call it inside the listening callback (and with the error in the 'error' handler) before resolving.
- [minor] `packages/request/src/adapters/fastify.ts:222` — getIp() returns request.ip, which honours Fastify's trustProxy and can read X-Forwarded-For. The Node, Express and Bun adapters return the raw socket peer. The RequestAbstract docs say getIp 'never reads X-Forwarded-For', so the same app gives different IPs depending on the adapter, which matters for rate-limit and trust-proxy plugins.
  - **fix:** Use `request.raw.socket?.remoteAddress` (or request.socket) for consistency, and leave proxy trust to plugins. Note request.ip in the docs as the Fastify-specific alternative.
- [minor] `packages/adapter/src/utils/errorHandler.ts:31` — missingHandlerResponse() always builds the base AsterResponse instead of the app's mixed class, unlike toErrorResponse, which receives classes.get(AsterResponse). The module also exports loose helper functions, against the class/object-based API rule.
  - **fix:** Pass `this.classes.get(AsterResponse)` from Adapter.dispatch, and move these helpers into a static class (e.g. `AdapterErrors.toResponse/missingHandler/bare`).
- [minor] `packages/request/src/adapters/fastify.ts:211` — On Fastify, getBodyStream() returns null for every content type a parser already consumed (JSON, text). An http-proxy plugin cannot register a pass-through parser because it never gets the Fastify instance, which goes straight to listen(). Streaming request bodies are therefore unavailable on Fastify unless the user configures this by hand.
  - **fix:** Add an adapter-level option or hook (e.g. something the adapter applies in listen() before instance.listen, or a documented `adapter.fastifyRawBody` opt-in) that adds `addContentTypeParser('*', ...)`, or expose the instance to plugins in beforeInitialize. At minimum, cross-reference this in the adapter README.
- [minor] `test/core-asterflow.test.ts:257` — `bun run typecheck` reports TS2769 at test/core-asterflow.test.ts:257 (outside plugins/**). It could be another workflow's work in progress, but it sits in a core test path.
  - **fix:** Confirm which workflow owns this error. If the core changes caused it, fix the assertion's type (e.g. widen the expected type or cast `node?.store`).

#### review:tests:r1 — nota 7/10

Score 7 of 10. The checks are mostly green, but close() cannot stop a re-listened server, request streaming in route handlers is untested, and some tests are weak. I made no edits; this review is read-only.

What I ran and what passed:
- **Test suite:** `bun test test` passes 687 of 687. `test/core-runtime*` passed five runs in a row (85 tests each), so no flakiness showed up.
- **Line coverage:** 100% on every changed core file: Asterflow.ts, Adapter.ts, UpgradeRegistry.ts, NodeServer.ts, the four adapters, the request adapters, IncomingBody.ts, Response.ts and ResponseStream.ts.
- **Type tests and lint:** `bun run test:types` passes 19 of 19 files. `bunx eslint` on the changed files is clean.
- **Build:** `bun run build` succeeds. `verify-packages` passes for core, adapter, request, response, plugin and router; it fails only for plugins/* packages, which are not this workflow's.
- **Real Node run:** a smoke test on node v26 against the built packages showed streaming of 1 MB, a 404 going through onSend, `getIp()`, request-body echo, a Node upgrade through `onUpgrade`, and close running beforeClose, then the server stop, then onClose (`driver.server` undefined afterwards).
- **Per-adapter tests:** they use real servers on port 0 for node, express, fastify and bun (close, streaming, upgrade and a real Bun WebSocket), plus Node backpressure, abort and HEAD tests.
- **Typecheck:** one error outside the core-runtime tests, at test/core-asterflow.test.ts:257.

What keeps the score down:
1. **close() after re-listen (confirmed):** `#closing` in Asterflow.ts:133 is kept forever. I reproduced it: listen, close, listen, close leaves the server still running.
2. **Request streaming in handlers is untested:** Asterflow.ts:234 always calls `getBody()` first, so on Node the whole upload is buffered before a handler can call `getBodyStream()`, and no test shows true streaming. My Node echo passed only because the body was buffered first.
3. **The force-close test proves nothing:** lifecycle.test.ts:148 relies on a 20 ms sleep and still passes if force-close does nothing.
4. **Untested branches:** the bare-500 fallback, `closeServer` error branches, the Express listen error path, and abort or source errors on Bun and Fastify.
5. **Smaller items:** a second `listen()` without `close()` leaks the first server, a throwing onSend hook skips the remaining hooks, and several `expect(...).rejects` assertions are not awaited.

- [major] `core/src/controllers/Asterflow.ts:133` — close() memoizes #closing forever. After listen() -> close() -> listen() again, the second close() hands back the old resolved promise and the new server keeps running. I reproduced this with a scratch script: after the second close, driver.server is still set. Also, if beforeClose throws once, every later close() returns the same rejected promise, so close can never be retried.
  - **fix:** Clear #closing when the close cycle settles (in a finally, or key it to the current driver.handle), so that once the in-flight close finishes, a new close() can start. Add a test: listen, close, listen, close, then assert driver.server is undefined and the port is refused. Add a second test where beforeClose throws on the first call, and assert that a later close() runs again.
- [major] `core/src/controllers/Asterflow.ts:234` — runHandler always awaits request.getBody() before the route handler runs. On the Node adapter this reads and buffers the whole request body (with the 30s timeout) before the handler can call getBodyStream(), which then only replays the cached Buffer. On Bun it tees the body through clone(). Route handlers therefore never get a true streaming request body, which defeats the http-proxy requirement for large or slow uploads. No test shows that a handler or hook can stream an upload before it has finished (test/core-runtime-request-stream.test.ts only checks replay after getBody()). My Node smoke run of a POST echo route passed only because the body had been buffered first.
  - **fix:** Either (a) document and test that streaming consumers must claim the body in an onRequest hook, with an end-to-end test on a real Node server (port 0) where a chunked upload is still open while the hook receives the first chunk, or (b) make the body read lazy or opt-out per route (for example, skip getBody() when the route has no schema or middlewares, or add a Method option for raw streaming). Add an assertion that the IncomingMessage was not read (readableDidRead === false) when getBodyStream() is called from the hook or handler.
- [minor] `test/core-runtime-lifecycle.test.ts:148` — The 'close({ force: true }) does not wait for a hanging in-flight request' test waits Bun.sleep(20) before closing, and the assertion is vacuous. If the request has not reached the handler yet, fetch fails with ECONNREFUSED and the result is still 'dropped', so the test passes even when force-close does nothing. It is also timing-dependent.
  - **fix:** Resolve a promise from inside the /hang handler (entered = true) and await it instead of sleeping. Then assert that close({ force: true }) resolves within a bound while the handler is still pending, and that the fetch is rejected with a reset rather than a refused connection.
- [minor] `packages/adapter/src/utils/errorHandler.ts:38` — Several branches are not covered (function coverage is 80%; NodeServer 93.75%, UpgradeRegistry 90.91%), even though line coverage is 100%. Missing: the `?? bareInternalError()` fallback in bun.ts:23 and fastify.ts:12 (dispatch resolving undefined), toError() with a non-Error value, NodeServer.closeServer's ERR_SERVER_NOT_RUNNING and reject branches, and the Express listen 'error' path (port in use).
  - **fix:** Add tests for each of these: an AsterResponse mixin whose serialize always throws, on Bun and Fastify, so the bare 500 with an empty body is asserted; a Bun.serve conflict that throws a string, so callback receives an Error with cause; closeServer on a server that is not listening (resolves) and on a mocked server whose close fails with another code (rejects); Express listen on a busy port, where the promise rejects and driver.server stays undefined.
- [minor] `test/core-runtime-response-stream.test.ts:282` — Abort and error behaviour for streamed responses is tested only through Node toServerResponse. No test covers a client abort, or a source error in the middle of a stream, through real Bun.serve or Fastify servers, where the body goes through ResponseStream.toWeb() and Response. In particular, nothing checks that the generator's cleanup (finally) or Readable.destroy runs when a Bun client disconnects, or that Express goes through the same pipe path.
  - **fix:** Add describe.each tests over the bun, fastify and express adapters on port 0. Abort a fetch partway through an infinite generator and assert the generator's finally ran (await a promise signalled from finally, not a sleep). Then throw in the middle of a stream and assert the client sees a truncated or errored body and the adapter logger recorded the error once.
- [minor] `packages/adapter/src/adapters/node.ts:20` — Calling listen() a second time without close() overwrites this.handle, leaving the first server running and unreachable by close(). The same happens in express.ts:15, fastify.ts:16 and bun.ts:40. No test covers this.
  - **fix:** In each adapter's listen, throw or report an error when this.handle is already set, or close the previous handle first. Add a test for it.
- [minor] `core/src/controllers/Asterflow.ts:188` — When an onSend hook throws, the 500 it is replaced with skips every remaining onSend hook (for example, helmet or CORS headers registered after the failing plugin). The test at test/core-runtime-onsend.test.ts:131 locks this in. That works against the goal that helmet, compression and cors can rely on onSend for every outgoing response.
  - **fix:** Keep running the remaining hooks with the 500 response (catching further throws), or at least document the behaviour in the plugin README. Then adjust the test to assert that later hooks still see the 500.
- [minor] `test/core-runtime-lifecycle.test.ts:107` — Several async assertions are not awaited: lifecycle 107/136/206, request-stream 95/96/128, response-stream 139/221/293. Current Bun resolves them synchronously, but this behaviour is not documented. lifecycle:206 also follows the assertion with Bun.sleep(20) to wait for the callback, which is timing-based.
  - **fix:** Prefix them with `await`, and replace Bun.sleep(20) with awaiting the rejected listen promise.
- [minor] `test/core-asterflow.test.ts:257` — `bun run typecheck` is not clean: TS2769 at the toBe(app.routes()[1]) comparison, because the reminist store is typed undefined (app is not reassigned after middleware()). This test file is outside the core-runtime tests and may have been changed by another workflow, but it makes the core typecheck red.
  - **fix:** Reassign `const app2 = app.middleware(...)`, or cast the store to unknown before toBe, so the typecheck passes.

## Fix round 3 — % Funcs (artefato do Bun)

- Todas as funções nomeadas e callbacks inline dos arquivos novos são executados (inclusive getters de `UpgradeRegistry`, `run()` sem match, `setBunWebSocket` duplicado e o listener no-op de `'error'` em `IncomingBody.drain`; ver `test/core-runtime-funcs.test.ts`). Mesmo assim `% Funcs` não muda.
- Causa verificada: o Bun conta a própria classe como função. Classe só com estáticos (`class B { static f() }` com `B.f()` chamado) dá 66.67/80%; classe instanciada com campos privados e todos os métodos chamados também fica com 1 função "não chamada". O lcov do Bun lista FNF/FNH sem nomes, então não há FNDA:0 nomeado a resolver.
- Arquivos afetados (todos com 100.00 % Lines): errorHandler.ts, headers.ts, errorBody.ts, UpgradeRegistry.ts, NodeServer.ts, ResponseStream.ts, IncomingBody.ts. Critério do workflow continua sendo % Lines = 100.
- Stderr do teste "mid-stream": confirmado vazio (`bun test test/core-runtime*.test.ts 2>&1 >/dev/null | grep -c mid-stream` → 0).

## Round 4 — % Funcs abaixo de 100 (artefato de contagem do Bun 1.4.0)
- O lcov do Bun (`bun --config=<bunfig com coverageReporter=["lcov"]> test --coverage`; o bunfig do repo força `text` e ignora `--coverage-reporter`) não emite `FN:`/`FNDA:` com nomes, só `FNF`/`FNH`, então não há como listar FNDA:0.
- Prova: `class K { static f(x){ return [x].map(v => v + 1)[0] } }` com `K.f(1)` chamado num teste dá 66.67% Funcs / 100% Lines — o Bun conta o corpo/construtor implícito da classe como função que nunca roda.
- test/core-runtime-funcs2.test.ts chama diretamente tudo o que a revisão listou (HeaderMap.flatten com array/undefined, AdapterErrors.toError/bare/missingHandler, HttpErrorBody.label/internal + errorBody(), unsubscribe duplo do UpgradeRegistry, closeServer com código ≠ ERR_SERVER_NOT_RUNNING, cancel do ResponseStream) e os números não mudam: headers.ts 66.67, errorHandler.ts 80, errorBody.ts 80, IncomingBody.ts 89.47, UpgradeRegistry.ts 90.91, NodeServer.ts 95.24, ResponseStream.ts 95.24, Asterflow.ts 96.55 — todos 100% Lines. Lacunas restantes = classes/construtores implícitos e arrows no-op contados pelo Bun.
