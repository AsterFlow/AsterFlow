import type { Adapter, Runtime } from '@asterflow/adapter'
import { AsterResponse } from '@asterflow/response'
import { MiddlewareRunner, type RouteDefinition } from '@asterflow/router'
import type { WebSocketRequest } from '../types/websocket'
import type { GuardResult, WebSocketApp } from '../types/websocketUpgrader'

/**
 * Applies to an upgrade what protects an ordinary request: the `onRequest` hooks of every
 * plugin (auth, jwt, rate-limit, session...) and the middlewares of the route. The hooks
 * run through the app itself; the last one, registered by this plugin, calls `pass()`.
 * A request that never reaches it was answered, hence refused, by another hook.
 */
export class UpgradeGuards {
  /** Upgrades whose hooks are running. */
  static readonly #checking = new WeakSet<object>()

  /**
   * Called by the last `onRequest` hook.
   *
   * @param request - Request the hooks run for.
   * @returns `true` when it is an upgrade under check, which no hook refused.
   */
  static pass(request: object): boolean {
    return UpgradeGuards.#checking.delete(request)
  }

  /**
   * Runs the hooks, then the middlewares.
   *
   * @param app - App the request arrived at.
   * @param route - Matched route.
   * @param request - Upgrade request.
   * @returns The refusal, or the context collected by the middlewares.
   */
  static async run(app: WebSocketApp, route: Pick<RouteDefinition, 'middlewares'>, request: WebSocketRequest): Promise<GuardResult> {
    const driver = app.driver as Adapter<Runtime>
    const ResponseClass = driver.classes.get(AsterResponse)
    if (driver.onRequest) {
      UpgradeGuards.#checking.add(request)
      try {
        const answer = await driver.onRequest(request, new ResponseClass())
        if (UpgradeGuards.#checking.has(request)) return { refusal: answer }
      } finally {
        UpgradeGuards.#checking.delete(request)
      }
    }
    const { response: refusal, context } = await MiddlewareRunner.run(route, { request, response: new ResponseClass() })
    return refusal ? { refusal } : { context }
  }
}
