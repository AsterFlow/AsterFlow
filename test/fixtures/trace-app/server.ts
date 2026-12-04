/**
 * Subprocess app of `test/trace-e2e.test.ts`: registers the tracer of `dev/trace`
 * when started with `ASTERFLOW_TRACE=1`, as the benchmark server does. Serves
 * `GET /hello` plus `GET /__trace`, which answers the span summary. Prints
 * `READY <origin>` once listening on an OS-assigned port.
 */
import { AsterFlow, Logger } from '../../../core/src/index.ts'
import { TraceCollector } from '../../../dev/trace/src/index.ts'
import { adapters } from '../../../packages/adapter/src/index.ts'
import { Method } from '../../../packages/router/src/index.ts'

/** Logger that discards every line, so stdout carries only the `READY` line. */
class SilentLogger extends Logger {
  protected override write(): void {}
}

const tracer = new TraceCollector()
const app = new AsterFlow({ driver: adapters.bun, logger: new SilentLogger() })
  .controller(new Method({ path: '/hello' }).type(Method.GET).handler(({ response }) => response.success({ hello: true })))
  .controller(new Method({ path: '/__trace' }).type(Method.GET).handler(({ response }) => response.success(tracer.summary())))
if (process.env.ASTERFLOW_TRACE === '1') app.use(tracer.plugin())

await app.listen({ port: 0, hostname: '127.0.0.1' })
console.log(`READY ${(app.driver.server as unknown as Bun.Server<unknown>).url.origin}`)
