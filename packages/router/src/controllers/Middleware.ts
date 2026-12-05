import { isAsterResponse, type Responders } from '@asterflow/response'
import type { RouteDefinition } from '../types/inspect'
import type { AnyShortCircuit, MiddlewareNext, MiddlewareOptions, MiddlewareRunArgs, MiddlewareRunResult } from '../types/middleware'
import { describe } from '../utils/describe'

/**
 * Brand of what `next(params)` returns. Only an object carrying it continues a chain, so an
 * object a guard returns by mistake (`{ status: 401 }`, a web `Response`) never lets a request through.
 */
const proceed = Symbol('next')

/** The type of `next()` is opaque to the middleware, which only returns it. */
const next = ((parameters: object) => ({ [proceed]: parameters })) as unknown as MiddlewareNext

/**
 * Step that runs before the handler of a route. `onRun` returns `next(params)` to continue or
 * a response to stop.
 */
export class Middleware<
  Responder extends Responders = Responders,
  const Name extends string = string,
  const Parameters extends Record<string, unknown> = Record<string, unknown>,
  /** Union of the `onRun` short-circuit responses (e.g. `response.unauthorized({...})`), each with its exact status/body. */
  Result extends AnyShortCircuit<Responder> = AnyShortCircuit<Responder>,
> {
  /**
   * Runs the middlewares of a route in order, until one returns (or throws) an `AsterResponse`.
   * The core runs it before a handler; a plugin that answers a route by itself (proxy, WebSocket
   * handshake) must run it first, so a guard attached with `.use()` is never skipped.
   *
   * @param route - Definition of the matched route.
   * @param args - Request, response and the body, when it was read.
   * @returns `response` when a middleware refused, and the context collected from `next()`.
   * @throws {TypeError} When a middleware returns neither `next(...)` nor a response: the request is not let through.
   * @example
   * ```ts
   * const { response: refusal, context } = await Middleware.run(route.definition, { request, response })
   * if (refusal) return refusal
   * ```
   */
  static async run(route: Pick<RouteDefinition, 'middlewares'>, { request, response, body }: MiddlewareRunArgs): Promise<MiddlewareRunResult> {
    const context: Record<string, unknown> = {}
    for (const middleware of route.middlewares) {
      let result: unknown
      try {
        result = await middleware.onRun({ request, response, schema: body, context, next })
      } catch (error) {
        if (!isAsterResponse(error)) throw error
        result = error
      }
      if (isAsterResponse(result)) return { response: result, context }
      const parameters: unknown = typeof result === 'object' && result !== null ? Reflect.get(result, proceed) : undefined
      if (parameters === undefined) {
        throw new TypeError(`Middleware "${middleware.name}" returned ${describe(result)}: return \`next({ ... })\` to continue or a response (\`return response.unauthorized(...)\`) to stop`)
      }
      Object.assign(context, parameters)
    }
    return { context }
  }

  readonly name: Name
  readonly onRun: MiddlewareOptions<Responder, Name, Parameters, Result>['onRun']

  /** @throws {TypeError} Without an `onRun` function. */
  constructor(options: MiddlewareOptions<Responder, Name, Parameters, Result>) {
    const { name, onRun } = options ?? {}
    if (typeof onRun !== 'function') {
      throw new TypeError(`new Middleware({ name, onRun }): \`onRun\` must be a function, got ${describe(onRun)}${name ? ` (middleware "${name}")` : ''}`)
    }
    this.name = name
    this.onRun = onRun
  }
}
