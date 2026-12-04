import { Reminist } from 'reminist'
import { Analyze } from 'url-ast'
import { METHODS } from '../types/method'
import type { AnyRouter } from '../types/router'
import type { RouteEntry, RoutesContext, RoutesOptions } from '../types/routes'
import { joinRoutePath, stripQuery, treePath } from '../utils/path'
import { Match } from './Match'
import { RouteInspector } from './RouteInspector'
import { Router } from './Router'

/** Tree key of each verb by its usual spellings: `match()` skips `toLowerCase()` (a new string) for them. */
const KEYS: ReadonlyMap<string, string> = new Map(METHODS.flatMap((method) => [[method.toUpperCase(), method], [method, method]]))

/**
 * Route table of an app (`app.routes`): registers the routes and finds the one of a request.
 *
 * @typeParam Pairs - Union of the `[path, route]` registered (type only).
 */
export class Routes<Pairs = never> {
  /** Type only: carries `Pairs` to the core (as a parameter: a table with more routes fits where fewer are expected). Does not exist at runtime. */
  declare readonly [RoutesContext]: (pair: Pairs) => void
  readonly #tree = new Reminist<Record<string, RouteEntry>, string[]>({ keys: [...METHODS] })
  readonly #list: RouteEntry[] = []
  readonly #options: RoutesOptions

  /** @param options - Logger and the check every route passes before it is stored. */
  constructor(options: RoutesOptions) {
    this.#options = options
  }

  /**
   * Registers a `Method`, or every route of a `Router`. A route without a path (neither
   * declared nor set by `@asterflow/fs`) is skipped with a warning.
   *
   * @param route - Method or router.
   * @param base - Base path.
   * @throws When the path template is invalid, when the same method and path are already
   * registered, when the path conflicts with another route, when a `Router` has no routes
   * or when `options.check` refuses the route.
   */
  add(route: AnyRouter, base = '/'): void {
    if (route instanceof Router) {
      const { routes } = RouteInspector.inspect(route)
      if (routes.length === 0) throw new Error('A Router is a group and this one has no routes: register routes with group.path(\'/sub\').handler(fn) before app.controller(group)')
      for (const child of routes) this.add(child, base)
      return
    }
    const definition = RouteInspector.inspect(route)
    if (!definition.path) {
      this.#options.logger.warn('Route not registered (no path declared)', {
        Route: definition.name,
        Solution: 'Declare the path: `new Method({ path: \'/users\' })`, or `.path(\'<sub>\')` on a Router. With @asterflow/fs it comes from the file.'
      })
      return
    }

    const path = joinRoutePath(base.startsWith('/') ? base : `/${base}`, definition.path)
    // The tree indexes paths only: with its query template, `/s?page.number` would never match `/s`.
    const pathname = treePath(path)
    const url = new Analyze(path)
    const [invalid] = url.errors
    if (invalid) throw new Error(`Invalid route path "${path}": ${invalid.message}`, { cause: invalid })
    for (const method of definition.methods) {
      const existing = this.#get(method, pathname)
      if (existing && treePath(existing.path) === pathname) throw new Error(`Route already registered: ${method.toUpperCase()} ${pathname}. Remove one of the two declarations or change its path or method`)
    }

    const entry: RouteEntry = { path, route, definition, methods: definition.methods, url }
    this.#options.check(entry)
    for (const method of definition.methods) this.#tree.add(method, pathname, entry)
    this.#list.push(entry)
  }

  /**
   * Route that answers `method` + `target` (see `match()`).
   *
   * @param method - HTTP method, in any case.
   * @param target - Request path, optionally with a query string.
   * @returns The route entry, or `undefined`.
   */
  find(method: string, target: string): RouteEntry | undefined {
    return this.match(method, target)?.entry
  }

  /**
   * Finds the route of a request: the exact method first; `HEAD` without its own route uses
   * `GET` (RFC 9110 §9.3.2); an `'all'` route comes last.
   *
   * @param method - HTTP method, in any case.
   * @param target - Request path; a query string is ignored here and kept in `match.target`.
   * @returns The route and its params, or `undefined`.
   */
  match(method: string, target: string): Match | undefined {
    const key = KEYS.get(method) ?? method.toLowerCase()
    const pathname = stripQuery(target)
    const entry = this.#get(key, pathname)
      ?? (key === 'head' ? this.#get('get', pathname) : undefined)
      ?? (key === 'all' ? undefined : this.#get('all', pathname))
    return entry && new Match(entry, target, pathname)
  }

  /** @returns Every registered route (one entry per `Method`, with its final path), in registration order. */
  list(): readonly RouteEntry[] {
    return this.#list
  }

  #get(key: string, pathname: string): RouteEntry | undefined {
    return this.#tree.find(key, pathname).node?.store
  }
}
