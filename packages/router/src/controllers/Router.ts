// `Router`: grouping with a prefix + middlewares inherited by the child routes.
import type { Responders } from '@asterflow/response'
import { MethodClass } from './Method'
import { LegacyForm } from './LegacyForm'
import { MiddlewareList } from './MiddlewareList'
import { RouteState } from './RouteState'
import type { MutableRouteState, RouterProps } from '../types/inspect'
import type { MethodKeys } from '../types/method'
import type { AnyMiddleware } from '../types/middleware'
import type { AnyRouter, NormalizeRouterPrefix, RouterConstructor, RouterOptions, RouterPathRoute, RouterTypeRoute } from '../types/router'
import { describe } from '../utils/describe'
import { joinRoutePath } from '../utils/path'

/**
 * Group of routes with a common prefix and common middlewares. Its routes are the last
 * step of each chain started with `type()` or `path()`, and the ones given to `controller()`.
 */
export class RouterClass<
  const Prefix extends string = string,
  const Middlewares extends readonly AnyMiddleware[] = [],
  const Responder extends Responders = Responders,
  const Routes extends readonly AnyRouter[] = [],
> {
  static {
    LegacyForm.removedFactories(this, 'Router', ['create', 'builder'], '`new Router({ path: \'/users\' }).path(\'/:id\').type(\'get\').handler(fn)`')
  }

  /** `true` for the routers of any copy of this package (an ESM app may load a CommonJS plugin). */
  static [Symbol.hasInstance](value: unknown): boolean {
    return this === RouterClass ? RouteState.router(value) !== undefined : Function.prototype[Symbol.hasInstance].call(this, value)
  }

  /** Type only: prefix, middlewares and the tuple given to `controller()` (routes started with `path()`/`type()` are not in it). */
  declare readonly [RouterProps]: { prefix: NormalizeRouterPrefix<Prefix>, middlewares: Middlewares, routes: Routes }

  /**
   * @param options - Prefix, name, description, middlewares and `controllers` (all optional).
   * @throws {TypeError} For the 2.x form `new Router({ methods: { ... } })`, an invalid middleware or an invalid controller.
   */
  constructor(options?: RouterOptions<Prefix, Middlewares, Routes>)
  constructor(...args: [options?: RouterOptions<Prefix, Middlewares, Routes>]) {
    LegacyForm.checkRouter(args)
    const options = args[0] ?? {}
    const { path, name, description, controllers = [] } = options
    RouteState.setRouter(this, { prefix: path ? joinRoutePath(path, '') : '', name, description, middlewares: MiddlewareList.option('new Router({ use })', options), routes: [] })
    this.controller(...controllers)
  }

  /**
   * Adds finished routes and other groups to this group, under its prefix and after its
   * middlewares. The routes are copied with the path and middlewares they already have, so the
   * same route can be in several groups. A group is closed by this call: a route added to it
   * later would be in no app, so it throws.
   *
   * @param routes - Routes (`Method`) and groups (`Router`).
   * @returns This group. Typed as the class and not as the `Router` alias, which reaches TS2589 with fewer nested groups.
   * @throws {TypeError} For any other value, a group without routes and the group itself.
   * @example
   * ```ts
   * export default new Router({ path: '/users' }).controller(listUsers, createUser)
   * ```
   */
  controller<const Added extends readonly AnyRouter[]>(...routes: Added): RouterClass<Prefix, Middlewares, Responder, readonly [...Routes, ...Added]>
  controller(...routes: readonly AnyRouter[]): unknown {
    RouteState.assertOpen(RouteState.router(this)!)
    for (const [index, entry] of routes.entries()) {
      if (RouteState.route(entry)) {
        this.#attach(entry)
        continue
      }
      const nested = RouteState.router(entry)
      const where = `Router.controller(...): the entry at position ${index}`
      if (!nested) throw new TypeError(`${where} is ${describe(entry)}${entry === undefined ? ' (a circular import?)' : ''}. Expected a route (\`Method\`) or a \`Router\``)
      if (nested === RouteState.router(this)) throw new TypeError(`${where} is the group itself`)
      if (nested.routes.length === 0) throw new TypeError(`${where} is a Router without routes: add its routes before it is attached`)
      nested.attached = true
      for (const route of nested.routes) this.#attach(route)
    }
    return this
  }

  /** Group route without its own path (with `@asterflow/fs`, the path comes from the file). */
  type<const K extends MethodKeys | readonly MethodKeys[]>(key: K): RouterTypeRoute<K, Middlewares, Responder, Prefix>
  type(key: MethodKeys | readonly MethodKeys[]): unknown {
    return this.#add(MethodClass.type(key), {})
  }

  /** Route at `prefix/sub`, starting from `GET`, with the group middlewares. */
  path<const Sub extends string>(sub: Sub): RouterPathRoute<Prefix, Sub, Middlewares, Responder>
  path(sub: string): unknown {
    return this.#add(new MethodClass(), { path: joinRoutePath(RouteState.router(this)!.prefix, sub), subPath: sub })
  }

  /** Adds a copy of `route` under the prefix and the middlewares of this group. */
  #attach(route: object): void {
    const group = RouteState.router(this)!
    const state = RouteState.route(route)!
    // A route without a path answers at the path of the group it came from.
    const own = state.path || state.group?.prefix || ''
    const copy: object = Object.create(Object.getPrototypeOf(route))
    RouteState.setRoute(copy, {
      ...state,
      path: group.prefix ? joinRoutePath(group.prefix, own) : own,
      subPath: own,
      middlewares: [...group.middlewares, ...state.middlewares],
      extensions: { ...state.extensions },
      group
    })
    group.routes.push(copy)
  }

  #add(base: object, patch: Partial<MutableRouteState>): object {
    const group = RouteState.router(this)!
    RouteState.assertOpen(group)
    const route = RouteState.derive(base, { ...patch, middlewares: group.middlewares, group })
    group.routes.push(route)
    return route
  }
}

/** Group of routes (see `RouterClass`). Same module as `const Router` (value+type merge). */
export type Router<
  Prefix extends string = string,
  Middlewares extends readonly AnyMiddleware[] = [],
  Responder extends Responders = Responders,
  Routes extends readonly AnyRouter[] = [],
> = RouterClass<Prefix, Middlewares, Responder, Routes>

export const Router: RouterConstructor = RouterClass
