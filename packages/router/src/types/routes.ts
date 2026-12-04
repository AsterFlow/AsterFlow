import type { AdapterLogger } from '@asterflow/adapter'
import type { Analyze, AnalyzeInstance } from 'url-ast'
import type { Method } from '../controllers/Method'
import type { RouteDefinition, RouteProps, PropsOf } from './inspect'
import type { MethodKeys, MethodProps } from './method'
import type { AnyRouter } from './router'
import type { Prettify } from './utils'

/** Phantom key (type only, never exists at runtime) that carries the registered routes of a `Routes`. */
export declare const RoutesContext: unique symbol

/**
 * Route registered in `Routes`; `Prettify` makes the hover show the labeled object.
 *
 * @typeParam Path - Route path.
 * @typeParam Route - Registered route.
 */
export type RouteEntry<Path extends string = string, Route extends AnyRouter = Method<MethodProps>> = Prettify<{
  readonly path: Path
  /** Registered route object (finished builder; no inspection members). */
  readonly route: Route
  /** Live route state (`RouteInspector.inspect(route)`), read by the core and plugins at no per-request cost. */
  readonly definition: RouteDefinition<[PropsOf<Route>] extends [never] ? MethodProps : PropsOf<Route>>
  readonly methods: Route extends { readonly [RouteProps]: { methods: infer Methods extends readonly MethodKeys[] } } ? Methods : readonly MethodKeys[]
  readonly url: Analyze<Path>
}>

/** Requested target: with the route parser applied (the route declares params or a query) or without one. */
export type MatchUrl = Analyze<string> | AnalyzeInstance<string, Analyze<string>>

/** Options of `new Routes(...)`. */
export interface RoutesOptions {
  /** Receives the warning of a route without a path. */
  logger: Pick<AdapterLogger, 'warn'>
  /** Called with each valid route before it is stored; throws to refuse it. */
  check(entry: RouteEntry): void
}
