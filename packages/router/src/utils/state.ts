import type { MutableRouteState, RouterState } from '../types/inspect'
import { joinRoutePath } from './path'

/*
 * State of the routes and routers. `Symbol.for` on purpose: an ESM application and a CommonJS
 * plugin load two copies of this package, and each copy has to read the routes of the other
 * (a `#private` field or `instanceof` would refuse them).
 */
const ROUTE = Symbol.for('asterflow.route.state')
const ROUTER = Symbol.for('asterflow.router.state')

const read = <State>(value: unknown, key: symbol): State | undefined =>
  typeof value === 'object' && value !== null ? Reflect.get(value, key) as State | undefined : undefined

/** State of a route, `undefined` for anything else. */
export const routeOf = (value: unknown) => read<MutableRouteState>(value, ROUTE)

/** State of a router, `undefined` for anything else. */
export const routerOf = (value: unknown) => read<RouterState>(value, ROUTER)

/** Attaches the state of a new route or router. */
export function attach(target: object, state: MutableRouteState | RouterState, kind: 'route' | 'router' = 'route'): void {
  Object.defineProperty(target, kind === 'route' ? ROUTE : ROUTER, { value: state })
}

/**
 * Refuses a change to a group whose routes were already copied into another group.
 *
 * @throws {TypeError} When the group is attached.
 */
export function assertOpen(group: RouterState): void {
  if (!group.attached) return
  throw new TypeError(`The Router "${group.name ?? (group.prefix || '/')}" is already attached to another Router: add its routes, and finish their chains, before \`controller(...)\``)
}

/**
 * New route with the state of `route` and the changes of `patch`. In the group that created it,
 * the new route takes the place of `route`; when `route` was already replaced (the chain was
 * branched) it becomes one more route of the group.
 *
 * @param route - Route a builder step was called on (never changed).
 * @param patch - Fields changed by the step.
 */
export function derive(route: object, patch: Partial<MutableRouteState>): object {
  const state = routeOf(route)
  if (!state) throw new TypeError('Expected a route created with `new Method()`, `Method.type()` or a `Router`')
  if (state.group) assertOpen(state.group)
  const next: object = Object.create(Object.getPrototypeOf(route))
  attach(next, { ...state, extensions: { ...state.extensions }, ...patch })
  const siblings = state.group?.routes
  if (siblings) {
    const index = siblings.indexOf(route)
    siblings.splice(index === -1 ? siblings.length : index, index === -1 ? 0 : 1, next)
  }
  return next
}

/** Sets the prefix of a router and re-bases the routes that are relative to it. */
export function setPrefix(state: RouterState, path: string): void {
  state.prefix = path && joinRoutePath(path, '')
  for (const route of state.routes) {
    const child = routeOf(route)
    if (child?.subPath !== undefined) child.path = joinRoutePath(state.prefix, child.subPath)
  }
}
