import { isAsterResponse } from '@asterflow/response'
import type { RouteDefinition } from '../types/inspect'
import type { AnyMiddleware, MiddlewareNext, MiddlewareRunArgs, MiddlewareRunResult } from '../types/middleware'
import { describe } from '../utils/describe'
import { Continuation } from './Continuation'

/**
 * Runs the middlewares of a route. The core uses it before a handler; a plugin that
 * answers a route by itself (proxy, WebSocket handshake) must run it first, so a guard
 * attached with `.use()` is never skipped.
 *
 * @example
 * ```ts
 * const { response: refusal, context } = await MiddlewareRunner.run(route.definition, { request, response })
 * if (refusal) return refusal
 * ```
 */
export class MiddlewareRunner {
  /**
   * Runs the chain in order, until a middleware returns (or throws) an `AsterResponse`.
   *
   * @param route - Definition of the matched route.
   * @param args - Request, response and the body, when it was read.
   * @returns `response` when a middleware refused, and the context collected from `next()`.
   * @throws {TypeError} When a middleware returns neither `next(...)` nor a response: the request is not let through.
   */
  static async run(route: Pick<RouteDefinition, 'middlewares'>, { request, response, body }: MiddlewareRunArgs): Promise<MiddlewareRunResult> {
    const context: Record<string, unknown> = {}
    for (const middleware of route.middlewares) {
      let result: unknown
      try {
        result = await middleware.onRun({ request, response, schema: body, context, next: MiddlewareRunner.#next })
      } catch (error) {
        if (!isAsterResponse(error)) throw error
        result = error
      }
      if (isAsterResponse(result)) return { response: result, context }
      Object.assign(context, MiddlewareRunner.#parameters(middleware, result))
    }
    return { context }
  }

  /** The type of `next()` is opaque to the middleware, which only returns it. */
  static readonly #next = ((parameters: object) => new Continuation(parameters)) as unknown as MiddlewareNext

  static #parameters(middleware: AnyMiddleware, result: unknown): object {
    if (result instanceof Continuation) return result.parameters
    throw new TypeError(
      `Middleware "${middleware.name}" returned ${describe(result)}: ` +
      'return `next({ ... })` to continue or a response (`return response.unauthorized(...)`) to stop'
    )
  }
}
