import { HttpErrorBody, type AsterResponse } from '@asterflow/response'
import { MiddlewareRunner } from '@asterflow/router'
import type { ErrorLog } from 'asterflow'
import type { HttpProxyConfig } from '../types/proxy'
import type { ProxyRoute } from '../types/proxyRouter'
import type { ProxyHookArgs, ProxySetupArgs } from '../types/proxyRuntime'
import type { HttpProxy } from './HttpProxy'
import { ProxyError, ProxyErrorCodes } from './ProxyError'
import { ProxyRouter } from './ProxyRouter'

/**
 * Glue between the HTTP proxy plugin and the core (internal, not exported by the package).
 *
 * - `register` (beforeInitialize): builds the app router and validates every `.proxy()` route.
 * - `handle` (onRequest): forwards the matching requests before the core 404 and `getBody()`.
 */
export class ProxyRuntime {
  /**
   * One `ProxyRouter` per app (key: the plugin context in that app), built
   * in `beforeInitialize`: an invalid config makes `listen()` fail.
   */
  static readonly #routers = new WeakMap<HttpProxyConfig, ProxyRouter>()

  /**
   * Builds the router of this app and validates (eagerly creating) the `.proxy()` of every registered route.
   *
   * @throws When a target is invalid, or when a `.proxy()` route declares a body
   * validation that a streamed body would silently skip.
   */
  static register({ instance, context, logger }: ProxySetupArgs): void {
    const proxyRouter = ProxyRuntime.#create(context, logger)
    for (const { definition, path } of instance.routes.list()) {
      const declared = definition.extensions.proxy
      if (!declared) continue
      const validated = definition.schema ? '.schema()' : 'multipart' in definition.extensions ? '.multipart()' : undefined
      if (validated) {
        throw new Error(`Route "${path}" combines .proxy() with ${validated}: the body is streamed to the upstream without being read, so it would not be validated. Remove ${validated}, or validate the body in a handler that calls the upstream itself.`)
      }
      proxyRouter.forRoute(declared, path)
    }
  }

  /**
   * Forwards the request when the route declares `.proxy()` or a `routes` map prefix matches.
   * Runs before the core 404 and `getBody()`: the body keeps streaming and map
   * prefixes do not need a registered route. The middlewares of the matched
   * route, if any, run first.
   *
   * @returns The upstream response, the refusal of a middleware, or `undefined` when nothing matches.
   */
  static async handle({ instance, request, response, router, match, context, logger }: ProxyHookArgs): Promise<AsterResponse | undefined> {
    const declared = router?.definition.extensions.proxy
    const proxyRouter = ProxyRuntime.#routers.get(context) ?? ProxyRuntime.#create(context, logger)
    const raw = request.getPath()
    // Fast path: without `.proxy()` and without a possible prefix, nothing to do.
    if (!declared && !proxyRouter.mayMatch(raw)) return
    const pathname = ProxyRouter.resolvePath(raw)
    const search = request.getSearch()
    let proxy: HttpProxy
    let route: ProxyRoute
    // A route with `.proxy()` wins over the `routes` map.
    if (declared) {
      proxy = proxyRouter.forRoute(declared)
      route = { rest: pathname, search }
    } else {
      const matched = proxyRouter.match(pathname)
      if (!matched) return
      proxy = matched.proxy
      route = { prefix: matched.stripped, rest: matched.rest, search }
    }

    // The guards that ran belong to the route of the raw path: another spelling must not lead to the path of another route.
    const method = request.getMethod()
    if (pathname !== raw && instance.routes.find(method, pathname) !== router) {
      return new ProxyError(403, ProxyErrorCodes.FORBIDDEN_TARGET, 'Proxy path escapes the route').toResponse(response)
    }
    const canonical = ProxyRouter.canonicalPath(pathname)
    if (canonical !== pathname) {
      const owner = instance.routes.find(method, canonical)
      if (owner !== undefined && owner !== router) {
        return new ProxyError(403, ProxyErrorCodes.FORBIDDEN_TARGET, 'Proxy path is another spelling of a registered route').toResponse(response)
      }
    }
    const refused = await ProxyRuntime.#guard({ request, response, router, match })
    return refused ?? proxy.forward(request, response, route)
  }

  /**
   * Middlewares of the matched route, with the path params in `request.url` as in a handler.
   *
   * @returns The response that ends the request, or `undefined` when it may be forwarded.
   */
  static async #guard({ request, response, router, match }: Pick<ProxyHookArgs, 'request' | 'response' | 'router' | 'match'>): Promise<AsterResponse | undefined> {
    if (!router || router.definition.middlewares.length === 0) return undefined
    if (match?.entry.url.ast.isDynamic) {
      try {
        void match.params
      } catch (err) {
        // Read by structure: the ESM and CJS copies of `ErrorLog` are different classes.
        const { code = 'E_PARAMS', message = String(err), start = 0, end = 0 } = (err ?? {}) as Partial<ErrorLog>
        return response.badRequest(HttpErrorBody.create(400, 'AST_ERROR', message, { code, start, end }))
      }
      request.url = match.url
    }
    return (await MiddlewareRunner.run(router.definition, { request, response })).response
  }

  /** Creates and keeps the router of the context (also the fallback if `beforeInitialize` did not run). */
  static #create(context: HttpProxyConfig, logger: ProxySetupArgs['logger']): ProxyRouter {
    const proxyRouter = new ProxyRouter(context, logger)
    ProxyRuntime.#routers.set(context, proxyRouter)
    return proxyRouter
  }
}
