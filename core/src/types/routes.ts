import type { ResponsePair } from '@asterflow/response'
import type { AnyMiddleware, AnyRouter, MethodKeys, MiddlewareResponses, MethodProps, Prettify, PropsOf, RouteDefinition, RouteProps } from '@asterflow/router'
import type { Analyze, NormalizePath } from 'url-ast'
import type { CombinePaths, InferPath } from './paths'
import type { UnionToIntersection } from './utils'

/**
 * Route entry in the Reminist tree; `Prettify` makes the hover show the labeled object.
 *
 * @typeParam Path - Route path.
 * @typeParam Route - Registered route.
 */
export type RouteEntry<Path extends string, Route extends AnyRouter> = Prettify<{
  readonly path: Path
  /** Registered route object (finished builder; no inspection members). */
  readonly route: Route
  /** Live route state (`RouteInspector.inspect(route)`), read by the core and plugins at no per-request cost. */
  readonly definition: RouteDefinition<[PropsOf<Route>] extends [never] ? MethodProps : PropsOf<Route>>
  readonly methods: Route extends { readonly [RouteProps]: { methods: infer Methods extends readonly MethodKeys[] } } ? Methods : readonly MethodKeys[]
  readonly url: Analyze<Path>
}>

/**
 * Handler (`[RouteProps].handler`) of a `Method`; `never` for a `Router`.
 *
 * @typeParam Route - Route.
 */
export type RouteHandler<Route extends AnyRouter> = Route extends { readonly [RouteProps]: { handler: infer Handler } } ? Handler : never

/**
 * Return type of the route handler, without the `Promise`.
 *
 * @typeParam Route - Route.
 */
export type RouteResponse<Route extends AnyRouter> =
  RouteHandler<Route> extends (...args: never[]) => infer Result ? Awaited<Result> : never

/**
 * Short-circuit responses of the route middlewares (`.use(...)`, `Router` ones included).
 *
 * @typeParam Route - Route.
 */
export type RouteMiddlewareResponse<Route extends AnyRouter> =
  Route extends { readonly [RouteProps]: { middlewares: infer Ms extends readonly AnyMiddleware[] } } ? MiddlewareResponses<Ms> : never

/**
 * Union of `{ status, body }` of everything the route can answer: every return
 * of the handler (the exact body of `success`/`notFound`/`send`, ...) plus the
 * short-circuit responses of the middlewares. Non-literal statuses are left out.
 *
 * @typeParam Route - Route.
 * @example
 * `.handler(({ response }) => response.success([{ id: 1 }]))` →
 * `{ status: 200, body: { id: number }[] }`.
 */
export type RouteResponses<Route extends AnyRouter> =
  ResponsePair<RouteResponse<Route> | Awaited<RouteMiddlewareResponse<Route>>>

/**
 * Only a `Method` becomes its own entry; a `Router` expands its children at
 * runtime and, in the type, falls back to `Record<string, RouteEntry<string, AnyRouter>>`.
 *
 * @typeParam Path - Route path.
 * @typeParam Route - Route.
 */
type RouteRecord<Path extends string, Route extends AnyRouter> =
  Route extends { readonly [RouteProps]: unknown } ? { readonly [K in Path]: RouteEntry<Path, Route> } : {}

/** Fallback for untyped routes (a `Router` expanded at runtime). */
type Fallback = Record<string, RouteEntry<string, AnyRouter>>

/**
 * Reminist context produced by `.controller(route)`.
 *
 * @typeParam Route - Route.
 */
export type BuildRouteContext<Route extends AnyRouter> =
  RouteRecord<NormalizePath<InferPath<Route>>, Route> & Fallback

/**
 * Reminist context produced by `.controller(basePath, routes)`, with the paths combined.
 *
 * @typeParam Base - Base path.
 * @typeParam Routes - Routes.
 */
export type BuildRoutesContext<Base extends string, Routes extends readonly AnyRouter[]> =
  UnionToIntersection<{ [K in keyof Routes]: RouteRecord<CombinePaths<Base, InferPath<Routes[K]>>, Routes[K]> }[number] & {}> & Fallback
