/**
 * Benchmark application shared by the micro and HTTP suites, so both measure
 * the same routes: a static route, a typed dynamic route and a validated POST.
 */
import { z } from 'zod'
import { AsterFlow } from '../../core/src/index.ts'
import type { AnyAdapter } from '../../packages/adapter/src/index.ts'
import { Method } from '../../packages/router/src/index.ts'

/** JSON body accepted by `POST /echo`. */
const echoSchema = z.object({ name: z.string().min(1), age: z.number().int().min(0) })

/** Payload sent by load generators to `POST /echo`. */
export const ECHO_BODY = JSON.stringify({ name: 'aster', age: 3 })

/**
 * Builds the benchmark app on a driver.
 *
 * @param driver - Adapter that serves the app.
 * @returns The configured AsterFlow instance.
 */
export function createBenchApp<D extends AnyAdapter>(driver: D) {
  return new AsterFlow({ driver })
    .controller(new Method({ path: '/ping' }).type(Method.GET).handler(({ response }) => response.success({ pong: true })))
    .controller(new Method({ path: '/users/:id.number' }).type(Method.GET).handler(({ response, url }) => response.success({ id: url.getParams().id })))
    .controller(new Method({ path: '/echo' }).type(Method.POST).schema(echoSchema).handler(({ response, schema }) => response.success(schema)))
}
