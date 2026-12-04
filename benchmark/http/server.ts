/**
 * HTTP benchmark server: the shared bench app on the native adapter of the
 * current runtime (Bun -> `adapters.bun`, Node -> `adapters.node`).
 *
 * Control routes (outside the measured window):
 * - `POST /__bench/reset`: zeroes runtime counters and trace spans (after warm-up);
 * - `GET /__bench/stats`: `{ runtime, trace }` snapshot.
 *
 * `BENCH_APP=kitchen` serves the kitchen-sink app (all plugins) instead;
 * `BENCH_APP=<matrix id>` serves an app of `shared/plugin-apps.ts`;
 * `BENCH_PROXY_TARGET` is the upstream origin of its `http-proxy` app.
 *
 * `ASTERFLOW_TRACE=1` registers the tracer of `dev/trace`; without it `trace` is empty.
 *
 * Prints `READY <port>` once listening; exits cleanly on SIGTERM/SIGINT so
 * `--cpu-prof` profiles are flushed.
 */
import { TraceCollector } from '../../dev/trace/src/index.ts'
import { adapters } from '../../packages/adapter/src/index.ts'
import type { AnyPlugin } from '../../packages/plugin/src/index.ts'
import { Method } from '../../packages/router/src/index.ts'
import { createKitchenSink } from '../apps/kitchen-sink/app.ts'
import { createBenchApp } from '../shared/app.ts'
import { createMatrixApp, MATRIX_IDS, type MatrixId } from '../shared/plugin-apps.ts'
import { RuntimeMonitor } from '../shared/runtime-metrics.ts'

const PORT = Number(process.env.PORT ?? 3000)
const HOST = process.env.HOST ?? '127.0.0.1'

const monitor = new RuntimeMonitor()
monitor.start()
const tracer = new TraceCollector()

const BENCH_APP = process.env.BENCH_APP ?? 'shared'
const KITCHEN = BENCH_APP === 'kitchen'
/** Matrix runtime options read from the environment. */
const MATRIX_OPTIONS = { proxyTarget: process.env.BENCH_PROXY_TARGET }
/** Plugin-matrix entry selected by `BENCH_APP`, if any. */
const MATRIX = (MATRIX_IDS as readonly string[]).includes(BENCH_APP) ? BENCH_APP as MatrixId : undefined

/** Minimal surface of both apps used to mount the control routes. */
type ControlTarget = Pick<ReturnType<typeof createBenchApp>, 'controller' | 'listen'> & { use(plugin: AnyPlugin): unknown }

// `.csrf(false)`: the CSRF-guarded apps would answer the token-less reset with 403 and never zero the counters.
const control = <A extends ControlTarget>(app: A) => {
  if (process.env.ASTERFLOW_TRACE === '1') app.use(tracer.plugin())
  return app
    .controller(new Method({ path: '/__bench/reset' }).type(Method.POST).csrf(false).handler(({ response }) => {
      monitor.reset()
      tracer.reset()
      return response.success({ ok: true })
    }))
    .controller(new Method({ path: '/__bench/stats' }).type(Method.GET).handler(async ({ response }) => {
      return response.success({ runtime: await monitor.snapshot(), trace: tracer.summary() })
    }))
}

/** Exits with code 0 so the runtime writes `--cpu-prof` output. */
const shutdown = (): void => {
  monitor.stop()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

if (typeof Bun !== 'undefined') {
  const app = control(KITCHEN ? createKitchenSink({ adapter: 'bun' }).app : MATRIX ? createMatrixApp(adapters.bun, MATRIX, MATRIX_OPTIONS) : createBenchApp(adapters.bun))
  await app.listen({ port: PORT, hostname: HOST })
} else {
  const app = control(KITCHEN ? createKitchenSink({ adapter: 'node' }).app : MATRIX ? createMatrixApp(adapters.node, MATRIX, MATRIX_OPTIONS) : createBenchApp(adapters.node))
  await app.listen({ port: PORT, host: HOST })
}
console.log(`READY ${PORT}`)
