import type { ResponsePair } from '@asterflow/response'
import type { AnyMiddleware, AnyRouter, MiddlewareResponses, RouteEntry, RouteProps, Routes } from '@asterflow/router'
import type { NormalizePath } from 'url-ast'
import type { CombinePaths, InferPath } from './paths'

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
 * Route context produced by `.controller(route)`.
 *
 * @typeParam Route - Route.
 */
export type BuildRouteContext<Route extends AnyRouter> =
  RouteRecord<NormalizePath<InferPath<Route>>, Route> & Fallback

/**
 * Route context produced by `.controller(basePath, routes)`, with the paths combined.
 *
 * @typeParam Base - Base path.
 * @typeParam Controllers - Controllers registered under the base path.
 */
export type BuildRoutesContext<Base extends string, Controllers extends readonly AnyRouter[]> =
  UnionToIntersection<{ [K in keyof Controllers]: RouteRecord<CombinePaths<Base, InferPath<Controllers[K]>>, Controllers[K]> }[number] & {}> & Fallback

/**
 * Route context of a typed route table (`typeof app.routes`).
 *
 * @typeParam T - A `Routes`.
 */
export type InferRoutesContext<T> = T extends Routes<infer Context> ? Context : never

/**
 * Converts a union of types into an intersection of types.
 * Useful for combining properties from multiple types into a single coalesced type.
 */
export type UnionToIntersection<U> =
  (U extends any ? (k: U) => void : never) extends ((k: infer I) => void)
    ? I
    : never
