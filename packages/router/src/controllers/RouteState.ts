import type { MutableRouteState, RouterState } from '../types/inspect'
import { joinRoutePath } from '../utils/path'

/**
 * Keys of the state of a route and of a router. `Symbol.for` on purpose: an ESM
 * application and a CommonJS plugin load two copies of this package, and each copy has
 * to read the routes of the other (a `#private` field or `instanceof` would refuse them).
 */
const ROUTE = Symbol.for('asterflow.route.state')
const ROUTER = Symbol.for('asterflow.router.state')

/** State storage shared by `Method`, `Router` and `RouteInspector`. Internal to the package. */
export class RouteState {
  /** State of a route, `undefined` for anything else. */
  static route(value: unknown): MutableRouteState | undefined {
    return RouteState.#read(value, ROUTE)
  }

  /** State of a router, `undefined` for anything else. */
  static router(value: unknown): RouterState | undefined {
    return RouteState.#read(value, ROUTER)
  }

  /** Attaches the state of a new route. */
  static setRoute(route: object, state: MutableRouteState): void {
    Object.defineProperty(route, ROUTE, { value: state })
  }

  /** Attaches the state of a new router. */
  static setRouter(router: object, state: RouterState): void {
    Object.defineProperty(router, ROUTER, { value: state })
  }

  /**
   * New route with the state of `route` and the changes of `patch`. In the group that
   * created it, the new route takes the place of `route`; when `route` was already
   * replaced (the chain was branched) it becomes one more route of the group.
   *
   * @param route - Route a builder step was called on (never changed).
   * @param patch - Fields changed by the step.
   */
  static derive(route: object, patch: Partial<MutableRouteState>): object {
    const state = RouteState.route(route)
    if (!state) throw new TypeError('Expected a route created with `new Method()`, `Method.type()` or a `Router`')
    if (state.group) RouteState.assertOpen(state.group)
    const next: object = Object.create(Object.getPrototypeOf(route))
    RouteState.setRoute(next, { ...state, extensions: { ...state.extensions }, ...patch })
    const siblings = state.group?.routes
    if (siblings) {
      const index = siblings.indexOf(route)
      siblings.splice(index === -1 ? siblings.length : index, index === -1 ? 0 : 1, next)
    }
    return next
  }

  /**
   * Refuses a change to a group whose routes were already copied into another group.
   *
   * @throws {TypeError} When the group is attached.
   */
  static assertOpen(group: RouterState): void {
    if (!group.attached) return
    throw new TypeError(`The Router "${group.name ?? (group.prefix || '/')}" is already attached to another Router: add its routes, and finish their chains, before \`controller(...)\``)
  }

  /** Sets the prefix of a router and re-bases the routes that are relative to it. */
  static setPrefix(state: RouterState, path: string): void {
    state.prefix = path && joinRoutePath(path, '')
    for (const route of state.routes) {
      const child = RouteState.route(route)
      if (child?.subPath !== undefined) child.path = joinRoutePath(state.prefix, child.subPath)
    }
  }

  static #read<State>(value: unknown, key: symbol): State | undefined {
    return typeof value === 'object' && value !== null ? Reflect.get(value, key) as State | undefined : undefined
  }
}
