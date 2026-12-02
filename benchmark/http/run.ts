/**
 * HTTP load runner: starts `http/server.ts` on Bun and/or Node, warms it up,
 * drives it with autocannon per scenario and writes one result per
 * runtime/scenario (`results/latest-http-<runtime>-<scenario>.json`).
 *
 * Usage: `bun http/run.ts [--runtime bun|node|all] [--scenario <id>|active|all]
 *   [--duration 10] [--warmup 3] [--connections 100] [--pipelining 1] [--profile]
 *   [--app shared|kitchen|matrix|<matrix id>] [--runs 3] [--node-build]`
 *
 * `--app kitchen` serves the kitchen-sink app (every plugin registered) instead of
 * the minimal shared app; its results are named `<runtime>-kitchen-<scenario>`.
 * `--app <id>` serves one app of `shared/plugin-apps.ts` (`bare`, one plugin,
 * `api-stack`, `web-stack`) and `--app matrix` runs all of them plus `kitchen`;
 * those results are named `<runtime>-<app>-<scenario>`. Requests carry
 * browser-like headers (origin, cookie, accept-encoding) so plugins do their work.
 *
 * `--profile` starts the server with `--cpu-prof` (written to `results/profiles/`)
 * and `ASTERFLOW_TRACE=1`, so per-phase spans are included in the result. Both add
 * overhead, so profiled results get a `-profile` suffix and never overwrite (or get
 * compared against) the plain baselines.
 *
 * Besides the shared `ping`/`params`/`echo` scenarios, each plugin app of the
 * matrix has an active-path scenario that makes the plugin do its real work:
 * `jwt` (valid Bearer), `auth` (guarded route), `static` (file hit), `proxy`
 * (proxied to a local upstream the runner starts), `upload` (multipart form
 * with a file), `csrf` (POST with a valid token and cookie), `session`
 * (read/write with the session cookie), `compress` (body above the threshold)
 * and `ws` (WebSocket upgrade + echo). `--scenario active` selects only those;
 * an active scenario runs only on the apps listed for it. Credentials (token,
 * cookies) are fetched once per server before the warm-up, so autocannon sends
 * prebuilt headers. `ws` is driven by a small built-in client (autocannon has
 * no WebSocket support) that reports echoed messages/s and connect latency.
 *
 * `--node-build` serves the Node runs from JavaScript bundled by
 * `bun build --target=node --sourcemap=external` (into `results/build/`), so Node
 * measures compiled code instead of `tsx`; those results get a `-build` suffix
 * and their profiles resolve back to TS through `scripts/analyze-cpuprofile.ts`.
 * npm packages stay external (the URL parser loads WebAssembly next to its
 * module). The kitchen sink is skipped there: its fs routes are TS loaded at runtime.
 *
 * `--runs N` (default 3) repeats each measured window on the same server and
 * reports the median of every metric; the per-run values and their relative
 * spread are kept in `details.runs` / `details.spread` so noise can be judged.
 *
 * Before the first measured server, each runtime gets one discarded warm-up
 * pass (first app, `/ping`, one `--warmup` window) so the first app of a matrix
 * is not measured on a cold machine.
 *
 * `--pin` (Linux, needs `taskset`) pins the server to the first half of the CPUs
 * and this process (autocannon) to the other half, so load generator and server
 * do not compete for the same cores. Ignored with a warning when unavailable.
 */
import autocannon, { type Options, type Result } from 'autocannon'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { createServer, type AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { JWT } from '../../plugins/jwt/src/index.ts'
import { ECHO_BODY } from '../shared/app.ts'
import { MATRIX_IDS, MATRIX_JWT_SECRET } from '../shared/plugin-apps.ts'
import { RESULTS_DIR, runtimeName, writeResult, type Metric } from '../shared/results.ts'
import type { RuntimeSnapshot } from '../shared/runtime-metrics.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

/** One HTTP request as autocannon sends it. */
type HttpRequest = Pick<Options, 'method' | 'body'> & { path: string, headers: Record<string, string> }

/** Scenario driven by autocannon. */
interface HttpScenario {
  kind: 'http'
  /** Apps the scenario applies to; `undefined` means every app. */
  apps?: readonly string[]
  /** Apps the scenario never runs on (e.g. CSRF-guarded ones, which reject a token-less POST with 403). */
  except?: readonly string[]
  /**
   * Builds the request, fetching credentials from the live server when needed.
   *
   * @param origin - `http://127.0.0.1:<port>` of the server.
   */
  request(origin: string): Promise<HttpRequest>
}

/** Scenario driven by the built-in WebSocket client. */
interface WsScenario {
  kind: 'ws'
  apps: readonly string[]
  /** Upgrade path. */
  path: string
}

type ScenarioDef = HttpScenario | WsScenario

/**
 * Wraps a fixed request.
 *
 * @param request - Request sent on every iteration.
 * @param apps - Apps the scenario applies to.
 * @returns The scenario.
 */
const fixed = (request: HttpRequest, apps?: readonly string[]): HttpScenario => ({ kind: 'http', apps, request: async () => request })

/**
 * `name=value` pairs of every `Set-Cookie` of a response, as a `Cookie` header.
 *
 * @param res - Response.
 * @returns The cookie header value.
 */
const cookiesOf = (res: Response): string => res.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ')

/**
 * Multipart body of the `upload` scenario, encoded once.
 *
 * @returns The bytes and their content type (with boundary).
 */
async function multipartBody(): Promise<{ body: Buffer, contentType: string }> {
  const form = new FormData()
  form.set('note', 'bench')
  form.set('file', new Blob(['x'.repeat(2048)], { type: 'text/plain' }), 'a.txt')
  const encoded = new Response(form)
  // Read the boundary before consuming the body: Bun drops it from the headers afterwards.
  const contentType = encoded.headers.get('content-type')!
  return { body: Buffer.from(await encoded.arrayBuffer()), contentType }
}

/** Scenarios, keyed by id: the shared ones first, then one active path per plugin. */
const SCENARIOS: Record<string, ScenarioDef> = {
  ping: fixed({ method: 'GET', path: '/ping', headers: {} }),
  params: fixed({ method: 'GET', path: '/users/42', headers: {} }),
  echo: { ...fixed({ method: 'POST', path: '/echo', body: ECHO_BODY, headers: { 'content-type': 'application/json' } }), except: ['csrf', 'web-stack'] },
  jwt: {
    kind: 'http',
    apps: ['jwt'],
    request: async () => ({ method: 'GET', path: '/jwt/me', headers: { authorization: `Bearer ${await new JWT({ secret: MATRIX_JWT_SECRET }).sign({ sub: 'bench' }, { expiresIn: '1h' })}` } })
  },
  auth: {
    kind: 'http',
    apps: ['auth'],
    request: async () => ({ method: 'GET', path: '/auth/me', headers: { authorization: `Bearer ${await new JWT({ secret: MATRIX_JWT_SECRET }).sign({ sub: 'bench' }, { expiresIn: '1h' })}` } })
  },
  static: fixed({ method: 'GET', path: '/static/a.txt', headers: {} }, ['static']),
  proxy: fixed({ method: 'GET', path: '/api/thing', headers: {} }, ['http-proxy']),
  upload: {
    kind: 'http',
    apps: ['multipart'],
    request: async () => {
      const { body, contentType } = await multipartBody()
      return { method: 'POST', path: '/upload', body, headers: { 'content-type': contentType } }
    }
  },
  csrf: {
    kind: 'http',
    apps: ['csrf'],
    request: async (origin) => {
      const res = await fetch(`${origin}/csrf/token`)
      const { token } = await res.json() as { token: string }
      return { method: 'POST', path: '/csrf/protected', headers: { origin, cookie: cookiesOf(res), 'x-csrf-token': token } }
    }
  },
  session: {
    kind: 'http',
    apps: ['session'],
    request: async (origin) => {
      const res = await fetch(`${origin}/session`, { method: 'POST' })
      await res.body?.cancel()
      return { method: 'POST', path: '/session', headers: { cookie: cookiesOf(res) } }
    }
  },
  compress: fixed({ method: 'GET', path: '/large', headers: {} }, ['compression']),
  ws: { kind: 'ws', apps: ['websocket'], path: '/ws' }
}

/** Ids of the shared scenarios (excluded by `--scenario active`). */
const SHARED_SCENARIOS = ['ping', 'params', 'echo']

type RuntimeId = 'bun' | 'node'

const { values } = parseArgs({
  options: {
    runtime: { type: 'string', default: 'all' },
    scenario: { type: 'string', default: 'all' },
    duration: { type: 'string', default: '10' },
    warmup: { type: 'string', default: '3' },
    connections: { type: 'string', default: '100' },
    pipelining: { type: 'string', default: '1' },
    runs: { type: 'string', default: '3' },
    profile: { type: 'boolean', default: false },
    'node-build': { type: 'boolean', default: false },
    pin: { type: 'boolean', default: false },
    app: { type: 'string', default: 'shared' }
  }
})

const APP_IDS: readonly string[] = ['shared', 'kitchen', ...MATRIX_IDS]
const apps = values.app === 'matrix' ? [...MATRIX_IDS, 'kitchen'] : [values.app]
for (const app of apps) if (!APP_IDS.includes(app)) throw new Error(`Unknown app: ${app}`)

/** Version of each runtime that serves the apps; this process is always Bun. */
const RUNTIME_NAMES: Record<RuntimeId, string> = {
  bun: runtimeName(),
  node: `node@${spawnSync('node', ['--version'], { encoding: 'utf8' }).stdout?.trim().slice(1) ?? 'unknown'}`
}

/** Headers a browser would send (exercise cookie, CORS and compression parsing). */
const BROWSER_HEADERS = { origin: 'https://a.test', 'accept-encoding': 'gzip, br', cookie: 'theme=dark; lang=en', 'user-agent': 'bench' }

const runtimes: RuntimeId[] = values.runtime === 'all' ? ['bun', 'node'] : [values.runtime as RuntimeId]
const scenarioIds = values.scenario === 'all'
  ? Object.keys(SCENARIOS)
  : values.scenario === 'active' ? Object.keys(SCENARIOS).filter((id) => !SHARED_SCENARIOS.includes(id)) : [values.scenario]
for (const s of scenarioIds) if (!(s in SCENARIOS)) throw new Error(`Unknown scenario "${s}"`)

/**
 * Whether a scenario applies to an app.
 *
 * @param id - Scenario id.
 * @param app - App id.
 * @returns `true` when the scenario's routes exist on that app.
 */
function appliesTo(id: string, app: string): boolean {
  const def = SCENARIOS[id]!
  if (def.kind === 'http' && def.except?.includes(app)) return false
  return def.apps?.includes(app) ?? true
}

/**
 * Asks the OS for a free TCP port.
 *
 * @returns A port number that was free a moment ago.
 */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('No port'))))
    })
  })
}

/**
 * Starts the upstream of the `proxy` scenario: a Node HTTP server answering a small JSON body.
 *
 * @returns The server and its origin.
 */
function startUpstream(): Promise<{ server: HttpServer, origin: string }> {
  const server = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ upstream: req.url }))
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })))
}

/**
 * Resolves `--pin`: the CPU list for the server, after moving this process
 * (autocannon and its workers) onto the other half of the CPUs.
 *
 * @returns The server's `taskset -c` list, or `undefined` when unpinned.
 */
function setupPinning(): string | undefined {
  if (!values.pin) return undefined
  const cpus = availableParallelism()
  const probe = spawnSync('taskset', ['-V'])
  if (process.platform !== 'linux' || probe.status !== 0 || cpus < 2) {
    console.warn('--pin ignored: needs Linux, taskset and at least 2 CPUs')
    return undefined
  }
  const half = Math.floor(cpus / 2)
  const server = `0-${half - 1}`
  const runner = `${half}-${cpus - 1}`
  const moved = spawnSync('taskset', ['-a', '-p', '-c', runner, String(process.pid)])
  if (moved.status !== 0) {
    console.warn('--pin ignored: could not move the runner process')
    return undefined
  }
  console.log(`pinned: server cpus ${server}, autocannon cpus ${runner}`)
  return server
}

/** CPU list the server is pinned to (`--pin`), if any. */
const SERVER_CPUS = setupPinning()

/**
 * Bundles `http/server.ts` for Node with external source maps (once per run).
 *
 * @returns Path of the bundled entry.
 */
const nodeBuild = (() => {
  let entry: string | undefined
  return (): string => {
    if (entry) return entry
    const outdir = join(RESULTS_DIR, 'build')
    const built = spawnSync('bun', ['build', '--target=node', '--packages=external', '--sourcemap=external', `--outdir=${outdir}`, join(HERE, 'server.ts')], { cwd: ROOT, stdio: 'inherit' })
    if (built.status !== 0) throw new Error(`bun build failed (code ${built.status})`)
    entry = join(outdir, 'server.js')
    return entry
  }
})()

/**
 * Spawns the benchmark server and waits for its `READY` line.
 *
 * @param runtime - Runtime to run it on.
 * @param port - Port to listen on.
 * @param app - App id passed as `BENCH_APP`.
 * @param proxyTarget - Upstream origin of the `http-proxy` app.
 * @returns The child process.
 */
function startServer(runtime: RuntimeId, port: number, app: string, proxyTarget: string): Promise<ChildProcess> {
  const profDir = join(RESULTS_DIR, 'profiles')
  if (values.profile) mkdirSync(profDir, { recursive: true })
  const prof = values.profile ? ['--cpu-prof', `--cpu-prof-dir=${profDir}`] : []
  const entry = join(HERE, 'server.ts')
  const [cmd, args] = runtime === 'bun'
    ? ['bun', [...prof, entry]]
    : values['node-build']
      ? ['node', ['--enable-source-maps', ...prof, nodeBuild()]]
      : ['node', ['--import', 'tsx', ...prof, entry]]
  const child = spawn(SERVER_CPUS ? 'taskset' : cmd, SERVER_CPUS ? ['-c', SERVER_CPUS, cmd, ...args] : args, {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      TSX_TSCONFIG_PATH: join(ROOT, '..', 'tsconfig.json'),
      BENCH_APP: app,
      BENCH_PROXY_TARGET: proxyTarget,
      ...(values.profile ? { ASTERFLOW_TRACE: '1' } : {})
    },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  return new Promise((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`${runtime} server exited early (code ${code})`)))
    child.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('READY')) resolve(child)
    })
  })
}

/**
 * Stops the server and waits for it to exit (flushes `--cpu-prof`).
 *
 * @param child - Server process.
 */
function stopServer(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    child.removeAllListeners('exit')
    child.once('exit', () => resolve())
    child.kill('SIGTERM')
  })
}

/**
 * Runs autocannon with one prebuilt request.
 *
 * @param origin - Server origin.
 * @param request - Request of the scenario.
 * @param duration - Seconds to run.
 * @returns The autocannon result.
 */
function load(origin: string, request: HttpRequest, duration: number): Promise<Result> {
  const { path, headers, ...rest } = request
  return autocannon({
    ...rest,
    headers: { ...BROWSER_HEADERS, ...headers },
    url: `${origin}${path}`,
    duration,
    connections: Number(values.connections),
    pipelining: Number(values.pipelining)
  })
}

/** Outcome of one WebSocket window. */
interface WsResult {
  /** Echoed messages per second, over all connections. */
  msgPerSec: number
  /** Upgrade latencies (connect to `open`), in milliseconds. */
  connectMs: number[]
  /** Failed connections or socket errors. */
  errors: number
}

/**
 * Drives the WebSocket echo route: opens `connections` sockets (timing each
 * upgrade), then keeps one message in flight per socket for `duration` seconds,
 * sending the next one as soon as the echo arrives.
 *
 * @param origin - Server origin (`http://...`).
 * @param path - Upgrade path.
 * @param duration - Seconds to run.
 * @returns Messages per second, connect latencies and errors.
 */
async function loadWs(origin: string, path: string, duration: number): Promise<WsResult> {
  const url = `${origin.replace('http', 'ws')}${path}`
  const connectMs: number[] = []
  let errors = 0
  let messages = 0
  let running = true
  const payload = JSON.stringify({ text: 'bench' })
  const open = await Promise.all(Array.from({ length: Number(values.connections) }, () => new Promise<WebSocket | undefined>((resolve) => {
    const started = performance.now()
    const socket = new WebSocket(url)
    socket.onopen = () => {
      connectMs.push(performance.now() - started)
      resolve(socket)
    }
    socket.onerror = () => {
      errors++
      resolve(undefined)
    }
  })))
  const sockets = open.filter((socket): socket is WebSocket => socket !== undefined)
  const started = performance.now()
  for (const socket of sockets) {
    socket.onmessage = () => {
      messages++
      if (running) socket.send(payload)
    }
    socket.send(payload)
  }
  await new Promise((resolve) => setTimeout(resolve, duration * 1000))
  running = false
  const elapsed = (performance.now() - started) / 1000
  for (const socket of sockets) socket.close()
  return { msgPerSec: messages / elapsed, connectMs, errors }
}

/**
 * Fetches a control route of the server.
 *
 * @param origin - Server origin.
 * @param path - Control path.
 * @param method - HTTP method.
 * @returns The parsed JSON body.
 * @throws When the server refuses it: a reset that did not happen would make GC and lag cumulative.
 */
async function control<T>(origin: string, path: string, method = 'GET'): Promise<T> {
  const res = await fetch(`${origin}${path}`, { method })
  if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}`)
  return await res.json() as T
}

/**
 * Builds a metric entry.
 *
 * @param value - Measured value.
 * @param unit - Unit label.
 * @param better - Improvement direction.
 * @returns The metric.
 */
const metric = (value: number, unit: string, better: Metric['better']): Metric => ({ value, unit, better })

/**
 * Median of a non-empty list.
 *
 * @param values - Samples.
 * @returns The median value.
 */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

/**
 * Server-side metrics of one window.
 *
 * @param runtime - Server runtime snapshot taken right after the window.
 * @returns Memory, event-loop and GC metrics.
 */
function runtimeMetrics(runtime: RuntimeSnapshot): Record<string, Metric> {
  const metrics: Record<string, Metric> = {
    rss: metric(runtime.rss, 'B', 'lower'),
    heapUsed: metric(runtime.heapUsed, 'B', 'lower'),
    eventLoopLagP99: metric(runtime.eventLoopLag.p99, 'ms', 'lower')
  }
  if (runtime.gc.supported) {
    metrics.gcCount = metric(runtime.gc.count, 'count', 'lower')
    metrics.gcPause = metric(runtime.gc.totalPause, 'ms', 'lower')
  }
  return metrics
}

/**
 * Client-side metrics of one autocannon window.
 *
 * @param result - Autocannon result.
 * @returns Throughput, latency and error metrics.
 */
const httpMetrics = (result: Result): Record<string, Metric> => ({
  reqPerSec: metric(result.requests.average, 'req/s', 'higher'),
  latencyP50: metric(result.latency.p50, 'ms', 'lower'),
  latencyP90: metric(result.latency.p90, 'ms', 'lower'),
  latencyP99: metric(result.latency.p99, 'ms', 'lower'),
  latencyP999: metric(result.latency.p99_9, 'ms', 'lower'),
  latencyMax: metric(result.latency.max, 'ms', 'lower'),
  throughput: metric(result.throughput.average, 'B/s', 'higher'),
  errors: metric(result.errors + result.timeouts + result.non2xx, 'count', 'lower')
})

/**
 * Client-side metrics of one WebSocket window.
 *
 * @param result - WebSocket window outcome.
 * @returns Message rate, connect latency and error metrics.
 */
function wsMetrics(result: WsResult): Record<string, Metric> {
  const sorted = [...result.connectMs].sort((a, b) => a - b)
  const at = (p: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0
  return {
    msgPerSec: metric(result.msgPerSec, 'msg/s', 'higher'),
    connectP50: metric(at(50), 'ms', 'lower'),
    connectP99: metric(at(99), 'ms', 'lower'),
    errors: metric(result.errors, 'count', 'lower')
  }
}

const RUNS = Math.max(1, Number(values.runs))
const upstream = await startUpstream()

/** Stats returned by `GET /__bench/stats`. */
interface ServerStats { runtime: RuntimeSnapshot, trace: Record<string, unknown> }

/**
 * Discarded warm-up pass: serves the first app on `runtime` and drives `/ping`
 * for one warm-up window, then stops it. The first measured server otherwise
 * starts on a cold machine (CPU frequency ramp-up, page cache, JIT of the runner
 * and of autocannon itself) and reads systematically slower than the apps after it.
 *
 * @param runtime - Runtime the next measured servers run on.
 */
async function prewarm(runtime: RuntimeId): Promise<void> {
  const app = apps.find((id) => !(runtime === 'node' && values['node-build'] && id === 'kitchen'))
  if (!app) return
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const server = await startServer(runtime, port, app, upstream.origin)
  try {
    await load(origin, { method: 'GET', path: '/ping', headers: {} }, Math.max(1, Number(values.warmup)))
    console.log(`prewarm    ${runtime.padEnd(4)} ${app} (discarded)`)
  } finally {
    await stopServer(server)
  }
}

try {
  for (const runtime of runtimes) await prewarm(runtime)
  for (const app of apps) for (const runtime of runtimes) {
    if (runtime === 'node' && values['node-build'] && app === 'kitchen') {
      // Its fs routes are `.ts` files loaded at runtime, which a bundle cannot carry.
      console.warn('kitchen: skipped on --node-build (fs routes are loaded from TypeScript at runtime)')
      continue
    }
    for (const scenario of scenarioIds.filter((id) => appliesTo(id, app))) {
      const def = SCENARIOS[scenario]!
      const port = await freePort()
      const origin = `http://127.0.0.1:${port}`
      const server = await startServer(runtime, port, app, upstream.origin)
      try {
        const request = def.kind === 'http' ? await def.request(origin) : undefined
        /**
         * Runs one window of the scenario.
         *
         * @param duration - Seconds to run.
         * @returns Client metrics and the raw autocannon result (HTTP only).
         */
        const window = async (duration: number): Promise<{ metrics: Record<string, Metric>, result?: Result }> => {
          if (def.kind === 'ws') return { metrics: wsMetrics(await loadWs(origin, def.path, duration)) }
          const result = await load(origin, request!, duration)
          return { metrics: httpMetrics(result), result }
        }
        await window(Number(values.warmup))
        const windows: Array<{ metrics: Record<string, Metric>, result?: Result, stats: ServerStats }> = []
        for (let run = 0; run < RUNS; run++) {
          await control(origin, '/__bench/reset', 'POST')
          const measured = await window(Number(values.duration))
          const stats = await control<ServerStats>(origin, '/__bench/stats')
          windows.push({ ...measured, metrics: { ...measured.metrics, ...runtimeMetrics(stats.runtime) }, stats })
        }
        const metrics: Record<string, Metric> = {}
        const spread: Record<string, number> = {}
        for (const [key, first] of Object.entries(windows[0]!.metrics)) {
          const samples = windows.map((w) => w.metrics[key]?.value ?? 0)
          const mid = median(samples)
          metrics[key] = metric(mid, first.unit, first.better)
          spread[key] = mid === 0 ? 0 : ((Math.max(...samples) - Math.min(...samples)) / Math.abs(mid)) * 100
        }
        const last = windows[windows.length - 1]!
        const build = runtime === 'node' && values['node-build'] ? '-build' : ''
        const base = app === 'shared' ? `${runtime}${build}-${scenario}` : `${runtime}${build}-${app}-${scenario}`
        const file = writeResult({
          kind: 'http',
          name: values.profile ? `${base}-profile` : base,
          runtime: RUNTIME_NAMES[runtime],
          date: new Date().toISOString(),
          metrics,
          details: {
            connections: last.result?.connections ?? Number(values.connections),
            pipelining: last.result?.pipelining ?? 1,
            duration: last.result?.duration ?? Number(values.duration),
            runs: windows.map((w) => Object.fromEntries(Object.entries(w.metrics).map(([k, m]) => [k, m.value]))),
            spread,
            runtime: last.stats.runtime,
            trace: last.stats.trace
          }
        })
        const [rateKey] = Object.keys(metrics) as [string]
        const rate = metrics[rateKey]!
        const p99 = metrics.latencyP99 ?? metrics.connectP99!
        console.log(`${app.padEnd(11)} ${runtime.padEnd(4)} ${scenario.padEnd(8)} ${Math.round(rate.value)} ${rate.unit} (±${spread[rateKey]!.toFixed(1)}% over ${RUNS})  p99 ${p99.value.toFixed(2)} ms  errors ${metrics.errors!.value}  -> ${file}`)
      } finally {
        await stopServer(server)
      }
    }
  }
} finally {
  upstream.server.close()
}
