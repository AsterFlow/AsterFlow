import { MethodClass } from '../controllers/Method'
import { derive, routeOf, routerOf, setPrefix } from '../utils/state'
import type { RouteDefinition, RouteProps, RouterDefinition, RouterProps } from '../types/inspect'
import type { MethodProps, RouteExtensions } from '../types/method'
import type { AnyMiddleware } from '../types/middleware'
import type { MergeProps } from '../types/utils'

/* How the core and the plugins read and extend routes, without these members showing up in the builder. */

/** Route state (`path`, `methods`, `middlewares`, `extensions`, `handler`, `schema`, `name`). */
export function inspect<P extends MethodProps>(route: { readonly [RouteProps]: P }): RouteDefinition<P>
export function inspect<Prefix extends string, M extends readonly AnyMiddleware[]>(router: { readonly [RouterProps]: { prefix: Prefix, middlewares: M } }): RouterDefinition<Prefix, M>
export function inspect(route: object): RouteDefinition | RouterDefinition {
  const state = routeOf(route) ?? routerOf(route)
  if (!state) throw new TypeError('inspect: expected a route (`Method`) or a `Router`')
  return state as RouteDefinition | RouterDefinition
}

/**
 * Plugin primitive: returns a new route with `data` merged into its `extensions`.
 *
 * @typeParam E - Members added to the handler `request`.
 * @param route - Route being built (not changed).
 * @param data - Extensions read back with `inspect(route).extensions`. `requiredPlugins`
 * is added to the names the route already has; any other key replaces the previous value.
 */
export function extend<E extends Record<string, unknown> = {}, P extends MethodProps = MethodProps>(route: MethodClass<P>, data?: RouteExtensions): MethodClass<MergeProps<P, { requestExt: P['requestExt'] & E }>>
export function extend(route: object, data?: RouteExtensions): unknown {
  const previous = routeOf(route)?.extensions
  const extensions: RouteExtensions = { ...previous, ...data }
  if (data?.requiredPlugins) extensions.requiredPlugins = [...new Set([...previous?.requiredPlugins ?? [], ...data.requiredPlugins])]
  return derive(route, { extensions })
}

/**
 * Adds a chain method (`.cors(...)`) to every route builder. The method is global, as it
 * has to exist before any app does. Store `requiredPlugins: ['<plugin name>']` when the route
 * must not be served by an app without the plugin. Type it by augmenting `MethodClass`.
 *
 * @param name - Method name.
 * @param method - Called with the route as `this`; returns `extend(this, { ... })`.
 * @throws {TypeError} When the name belongs to the builder or to another plugin.
 * @example
 * ```ts
 * declare module '@asterflow/router' {
 *   interface RouteExtensions { tag?: string }
 *   interface MethodClass<Props extends MethodProps = DefaultMethodProps> { tag(tag: string): MethodClass<Props> }
 * }
 * augment('tag', function (tag: string) { return extend(this, { tag }) })
 * ```
 */
export function augment(name: string, method: (this: MethodClass, ...args: never[]) => object): void {
  const existing: unknown = Reflect.get(MethodClass.prototype, name)
  // The same code again is a reloaded module (watch mode), not a conflict.
  if (existing !== undefined && String(existing) !== String(method)) {
    throw new TypeError(`augment: the route builder already has a \`${name}\` method`)
  }
  Object.defineProperty(MethodClass.prototype, name, { value: method, configurable: true, writable: true })
}

/** Path derived from the file (`@asterflow/fs`), applied only if the route/group did not declare one. */
export function mount(route: unknown, path: string): void {
  const method = routeOf(route)
  if (method) { method.path ||= path; return }
  const router = routerOf(route)
  if (router && !router.prefix) setPrefix(router, path)
}
