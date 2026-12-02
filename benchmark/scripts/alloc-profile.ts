/**
 * Allocation profile of one matrix app on Node, normalized by requests served.
 *
 * `node --heap-prof` only reports objects still alive when the profile is written,
 * so it cannot show the garbage that drives young-generation collections. This
 * script samples through the inspector with collected objects included, and
 * prints bytes allocated per request by function (mapped to TypeScript).
 *
 * GC is measured first, in separate windows without the sampler, as the
 * difference of two `/__bench/stats` snapshots: it does not depend on
 * `POST /__bench/reset`, so it is also correct on CSRF-guarded apps.
 *
 * Usage: `bun scripts/alloc-profile.ts --app csrf [--path /ping] [--runs 3] [--duration 5] [--warmup 2] [--top 25] [--all] [--entry server.js]`
 * `--all` keeps runtime frames (default: AsterFlow source only). `--entry` measures an already built
 * bundle (with its `.map`) instead of the current source, to compare two builds.
 */
import autocannon from 'autocannon'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { RESULTS_DIR } from '../shared/results.ts'
import type { RuntimeSnapshot } from '../shared/runtime-metrics.ts'

/** Node of a sampling heap profile (Chrome DevTools protocol, `HeapProfiler`). */
interface AllocationNode {
  callFrame: { functionName: string, url: string, lineNumber: number, columnNumber: number }
  /** Bytes allocated by this frame itself. */
  selfSize: number
  children: AllocationNode[]
}

/** Server process with its HTTP origin and inspector address. */
interface Server { child: ChildProcess, origin: string, inspector: string }

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(ROOT, '..')
/** Path prefixes that count as AsterFlow source. */
const OWN = /^(core|packages\/[^/]+|plugins\/[^/]+)\/src\//
/** Average bytes between two samples. */
const SAMPLING_INTERVAL = 16 * 1024
/** Same headers as `http/run.ts`, so plugins take their active path. */
const HEADERS = { origin: 'https://a.test', 'accept-encoding': 'gzip, br', cookie: 'theme=dark; lang=en', 'user-agent': 'bench' }

const { values } = parseArgs({
  options: {
    app: { type: 'string', default: 'bare' },
    path: { type: 'string', default: '/ping' },
    runs: { type: 'string', default: '3' },
    duration: { type: 'string', default: '5' },
    warmup: { type: 'string', default: '2' },
    top: { type: 'string', default: '25' },
    all: { type: 'boolean', default: false },
    entry: { type: 'string' }
  }
})

/**
 * Bundles the benchmark server for Node, next to its source map.
 *
 * @returns Path of the bundled entry.
 */
function build(): string {
  const outdir = join(RESULTS_DIR, 'build-alloc')
  const built = spawnSync('bun', ['build', '--target=node', '--packages=external', '--sourcemap=external', `--outdir=${outdir}`, join(ROOT, 'http', 'server.ts')], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] })
  if (built.status !== 0) throw new Error(`bun build failed (code ${built.status})`)
  return join(outdir, 'server.js')
}

/**
 * Starts the server with the inspector on a free port.
 *
 * @param entry - Bundled server.
 * @returns The running server.
 */
function start(entry: string): Promise<Server> {
  const port = 20000 + Math.floor(Math.random() * 20000)
  const child = spawn('node', ['--inspect=127.0.0.1:0', entry], { cwd: ROOT, env: { ...process.env, PORT: String(port), BENCH_APP: values.app }, stdio: ['ignore', 'pipe', 'pipe'] })
  return new Promise((done, reject) => {
    let inspector = ''
    child.once('exit', (code) => reject(new Error(`server exited early (code ${code})`)))
    child.stderr.on('data', (chunk: Buffer) => { inspector ||= /ws:\/\/\S+/.exec(chunk.toString())?.[0] ?? '' })
    child.stdout.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('READY')) done({ child, origin: `http://127.0.0.1:${port}`, inspector })
    })
  })
}

/** Minimal DevTools protocol client. */
class Inspector {
  readonly #socket: WebSocket
  readonly #pending = new Map<number, (result: unknown) => void>()
  #id = 0

  /** @param socket - Open inspector socket. */
  private constructor(socket: WebSocket) {
    this.#socket = socket
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data)) as { id?: number, result?: unknown, error?: { message: string } }
      if (message.error) throw new Error(message.error.message)
      if (message.id !== undefined) this.#pending.get(message.id)?.(message.result)
    }
  }

  /**
   * @param url - Inspector address.
   * @returns A connected client.
   */
  static connect(url: string): Promise<Inspector> {
    const socket = new WebSocket(url)
    return new Promise((done, reject) => {
      socket.onopen = () => done(new Inspector(socket))
      socket.onerror = () => reject(new Error(`cannot connect to ${url}`))
    })
  }

  /**
   * Calls a protocol method.
   *
   * @typeParam T - Result shape.
   * @param method - Method name.
   * @param params - Method params.
   * @returns The result.
   */
  call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.#id
    return new Promise((done) => {
      this.#pending.set(id, (result) => done(result as T))
      this.#socket.send(JSON.stringify({ id, method, params }))
    })
  }

  /** Closes the connection. */
  close(): void {
    this.#socket.close()
  }
}

/**
 * Drives one window of load.
 *
 * @param origin - Server origin.
 * @param duration - Seconds.
 * @returns Requests answered with 2xx.
 */
async function load(origin: string, duration: number): Promise<number> {
  const result = await autocannon({ url: `${origin}${values.path}`, headers: HEADERS, connections: 100, duration })
  if (result.errors + result.non2xx > 0) throw new Error(`${result.errors} errors, ${result.non2xx} non-2xx answers`)
  return result['2xx']
}

/**
 * Reads the cumulative GC counters.
 *
 * @param origin - Server origin.
 * @returns Collections and total pause (ms) so far.
 */
async function gc(origin: string): Promise<{ count: number, totalPause: number }> {
  const { runtime } = await (await fetch(`${origin}/__bench/stats`)).json() as { runtime: RuntimeSnapshot }
  if (!runtime.gc.supported) throw new Error('the server does not report GC')
  return runtime.gc
}

/**
 * Sums self bytes by function over the call tree.
 *
 * @param root - Profile root.
 * @param entry - Bundled server, whose `.map` resolves the frames.
 * @returns Bytes keyed by `name  file:line`.
 */
function byFunction(root: AllocationNode, entry: string): Map<string, number> {
  const map = new SourceMap(JSON.parse(readFileSync(`${entry}.map`, 'utf8')))
  const bytes = new Map<string, number>()
  const stack = [root]
  for (let node = stack.pop(); node; node = stack.pop()) {
    stack.push(...node.children)
    if (node.selfSize === 0) continue
    const { functionName, url, lineNumber, columnNumber } = node.callFrame
    let location = url || '(native)'
    if (url.endsWith(entry)) {
      const original = map.findEntry(lineNumber, columnNumber)
      if ('originalSource' in original) location = `${relative(REPO, resolve(dirname(entry), original.originalSource))}:${original.originalLine + 1}`
    }
    const key = `${functionName || '(anonymous)'}  ${location}`
    bytes.set(key, (bytes.get(key) ?? 0) + node.selfSize)
  }
  return bytes
}

const entry = values.entry ? resolve(values.entry) : build()
const server = await start(entry)
try {
  const duration = Number(values.duration)
  await load(server.origin, Number(values.warmup))
  for (let run = 1; run <= Number(values.runs); run++) {
    const before = await gc(server.origin)
    const requests = await load(server.origin, duration)
    const after = await gc(server.origin)
    const count = after.count - before.count
    const pause = after.totalPause - before.totalPause
    console.log(`window ${run}: ${Math.round(requests / duration)} req/s  gc ${count} (${pause.toFixed(0)} ms)  per 100k req: ${(count / requests * 1e5).toFixed(1)} gc, ${(pause / requests * 1e5).toFixed(0)} ms`)
  }
  const inspector = await Inspector.connect(server.inspector)
  await inspector.call('HeapProfiler.startSampling', { samplingInterval: SAMPLING_INTERVAL, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true })
  const requests = await load(server.origin, duration)
  const { profile } = await inspector.call<{ profile: { head: AllocationNode } }>('HeapProfiler.stopSampling')
  inspector.close()
  const rows = [...byFunction(profile.head, entry)]
  const sum = (list: typeof rows): number => list.reduce((total, [, size]) => total + size, 0) / requests
  const own = rows.filter(([key]) => OWN.test(key.slice(key.indexOf('  ') + 2)))
  console.log(`\n${values.app} ${values.path}: ${sum(rows).toFixed(0)} B/req allocated, ${sum(own).toFixed(0)} B/req in AsterFlow source\n`)
  const shown = (values.all ? rows : own).sort((a, b) => b[1] - a[1]).slice(0, Number(values.top))
  for (const [key, size] of shown) console.log(`${(size / requests).toFixed(0).padStart(7)} B/req  ${key}`)
} finally {
  server.child.removeAllListeners('exit')
  server.child.kill('SIGTERM')
}
