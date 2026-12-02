import { MethodClass, type Method } from './Method'
import { RouteState } from './RouteState'
import type { RouteDefinition, RouteProps, RouterDefinition, RouterProps } from '../types/inspect'
import type { MethodProps, RouteExtensions } from '../types/method'
import type { AnyMiddleware } from '../types/middleware'
import type { MergeProps } from '../types/utils'

/** How the core and the plugins read and extend routes, without these members showing up in the builder. */
export class RouteInspector {
  /** Route state (`path`, `methods`, `middlewares`, `extensions`, `handler`, `schema`, `name`). */
  static inspect<P extends MethodProps>(route: { readonly [RouteProps]: P }): RouteDefinition<P>
  static inspect<Prefix extends string, M extends readonly AnyMiddleware[]>(router: { readonly [RouterProps]: { prefix: Prefix, middlewares: M } }): RouterDefinition<Prefix, M>
  static inspect(route: object): RouteDefinition | RouterDefinition {
    const state = RouteState.route(route) ?? RouteState.router(route)
    if (!state) throw new TypeError('RouteInspector.inspect: expected a route (`Method`) or a `Router`')
    return state as RouteDefinition | RouterDefinition
  }

  /** `true` for a route (`Method`). */
  static isMethod(value: unknown): value is Method<MethodProps> {
    return RouteState.route(value) !== undefined
  }

  /**
   * Plugin primitive: returns a new route with `data` merged into its `extensions`.
   *
   * @typeParam E - Members added to the handler `request`.
   * @param route - Route being built (not changed).
   * @param data - Extensions read back with `inspect(route).extensions`. `requiredPlugins`
   * is added to the names the route already has; any other key replaces the previous value.
   */
  static extend<E extends Record<string, unknown> = {}, P extends MethodProps = MethodProps>(route: MethodClass<P>, data?: RouteExtensions): MethodClass<MergeProps<P, { requestExt: P['requestExt'] & E }>>
  static extend(route: object, data?: RouteExtensions): unknown {
    const previous = RouteState.route(route)?.extensions
    const extensions: RouteExtensions = { ...previous, ...data }
    if (data?.requiredPlugins) extensions.requiredPlugins = [...new Set([...previous?.requiredPlugins ?? [], ...data.requiredPlugins])]
    return RouteState.derive(route, { extensions })
  }

  /**
   * Adds a chain method (`.cors(...)`) to every route builder. The method is global, as it
   * has to exist before any app does. Store `requiredPlugins: ['<plugin name>']` when the route
   * must not be served by an app without the plugin. Type it by augmenting `MethodClass`.
   *
   * @param name - Method name.
   * @param method - Called with the route as `this`; returns `RouteInspector.extend(this, { ... })`.
   * @throws {TypeError} When the name belongs to the builder or to another plugin.
   * @example
   * ```ts
   * declare module '@asterflow/router' {
   *   interface RouteExtensions { tag?: string }
   *   interface MethodClass<Props extends MethodProps = DefaultMethodProps> { tag(tag: string): MethodClass<Props> }
   * }
   * RouteInspector.addMethod('tag', function (tag: string) { return RouteInspector.extend(this, { tag }) })
   * ```
   */
  static addMethod(name: string, method: (this: MethodClass, ...args: never[]) => object): void {
    const existing: unknown = Reflect.get(MethodClass.prototype, name)
    // The same code again is a reloaded module (watch mode), not a conflict.
    if (existing !== undefined && String(existing) !== String(method)) {
      throw new TypeError(`RouteInspector.addMethod: the route builder already has a \`${name}\` method`)
    }
    Object.defineProperty(MethodClass.prototype, name, { value: method, configurable: true, writable: true })
  }

  /** Path derived from the file (`@asterflow/fs`), applied only if the route/group did not declare one. */
  static mount(route: unknown, path: string): void {
    const method = RouteState.route(route)
    if (method) { method.path ||= path; return }
    const router = RouteState.router(route)
    if (router && !router.prefix) RouteState.setPrefix(router, path)
  }
}
