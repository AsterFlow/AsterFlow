import type { ResponsePair } from '@asterflow/response'
import type { AnyMiddleware, AnyRouter, JoinRouterPath, MergeProps, Method, MethodProps, MiddlewareResponses, NormalizeRouterPrefix, RouteEntry, RouteProps, RouterProps, Routes } from '@asterflow/router'
import type { CombinePaths } from './paths'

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

/** Path of a route inside its group: without its own path it answers where its chain started (`mount`). */
type OwnPath<Props> =
  Props extends { mount: infer Mount extends string } ? Mount : Props extends { path: infer Path extends string } ? Path : string

/** Whether the start of `Path` is unknown: `string`, or a pattern such as `${string}/:id`. */
type HasOpenStart<Path extends string> = string extends (Path extends `${infer Head}/${string}` ? Head : Path) ? true : false

/** An open path under a known `Base`: `/v1${string}/:id` covers `/v1/:id` and `/v1/users/:id`. */
type JoinOpen<Base extends string, Path extends string> =
  NormalizeRouterPrefix<Base> extends '' | '/' ? string extends Path ? `/${string}` : Path : `${NormalizeRouterPrefix<Base>}${Path}`

/**
 * `Path` under `Base`, with its param types and query. Either may be open: `new Router()` takes
 * its prefix from the file with `@asterflow/fs`, or has none.
 */
type Join<Base extends string, Path extends string> =
  string extends Base ? string extends Path ? string : JoinRouterPath<Base, Path>
    : HasOpenStart<Path> extends true ? JoinOpen<Base, Path> : JoinRouterPath<Base, Path>

/** Routes in the type of a group; one broad route when the type does not list them. */
type Listed<Routes extends readonly AnyRouter[]> =
  Routes extends readonly [] ? Method<MethodProps> : readonly AnyRouter[] extends Routes ? Method<MethodProps> : Routes[number]

/** `[prefix, middlewares, route]` of each member of the groups in `Nodes`, one level down. */
type Members<Nodes> =
  Nodes extends readonly [infer Prefix extends string, infer Middlewares extends readonly AnyMiddleware[], { readonly [RouterProps]: { prefix: infer Inner extends string, middlewares: infer Own extends readonly AnyMiddleware[], routes: infer Routes extends readonly AnyRouter[] } }]
    ? Listed<Routes> extends infer Route ? Route extends unknown ? readonly [Join<Prefix, Inner>, [...Middlewares, ...Own], Route] : never : never
    : never

/** Finished routes in `Nodes`, as `Router.controller()` copies them: under the prefix and after the middlewares of the group. */
type Attached<Nodes> =
  Nodes extends readonly [infer Prefix extends string, infer Middlewares extends readonly AnyMiddleware[], { readonly [RouteProps]: infer Props extends MethodProps }]
    ? Method<MergeProps<Props, { path: Join<Prefix, OwnPath<Props>>, mount: undefined, middlewares: [...Middlewares, ...Props['middlewares']] }>>
    : never

/** Walks nested groups level by level: a tail call, so nesting does not add instantiation depth. */
type Walk<Nodes, Done = never> = [Nodes] extends [never] ? Done : Walk<Members<Nodes>, Done | Attached<Nodes>>

/** First level of `Walk`: its prefix is not joined to anything. */
type Root<Route> =
  Route extends { readonly [RouterProps]: { prefix: infer Prefix extends string, middlewares: infer Middlewares extends readonly AnyMiddleware[], routes: infer Routes extends readonly AnyRouter[] } }
    ? Listed<Routes> extends infer Member ? Member extends unknown ? readonly [Prefix, Middlewares, Member] : never : never
    : never

/**
 * Finished routes of `Route`: itself, or the ones given to `controller()` of a `Router`. The type
 * of a group does not change with `group.path()`: a group that only has those routes gives one
 * broad route, under its prefix.
 */
type FlatRoutes<Route> = Route extends { readonly [RouterProps]: unknown } ? Walk<Root<Route>> : Route

/** Path and type of a finished route. The path has no param types and no query, as the keys of `InferRoutesContext`. */
type Pair<Base extends string, Route> =
  Route extends { readonly [RouteProps]: { path: infer Path extends string } } & AnyRouter
    ? readonly [path: Join<Base, Path> extends infer Joined extends string ? HasOpenStart<Joined> extends true ? Joined : NormalizeRouterPrefix<CombinePaths<'/', Joined>> : never, route: Route]
    : never

/**
 * Union with one `[path, route]` per route that `Route` registers under `Base`. A union, and not an object
 * by path, because two verbs can share a path.
 *
 * @typeParam Base - Base path.
 * @typeParam Route - Route or group; a union gives the pairs of all.
 */
export type RoutePairs<Base extends string, Route extends AnyRouter> = Pair<Base, FlatRoutes<Route>>

/** Entry of each pair. */
type EntryOf<Pairs> = Pairs extends readonly [infer Path extends string, infer Route extends AnyRouter] ? RouteEntry<Path, Route> : never

/** Pairs whose path is a pattern (`/v1${string}`). */
type OpenPairs<Pairs> = Pairs extends readonly [infer Path extends string, unknown] ? {} extends Record<Path, 1> ? Pairs : never : never

/** Known start of a pattern: `/v1` in `/v1${string}/:id`. */
type Start<Path extends string, Known extends string = ''> =
  Path extends `${infer Char}${infer Rest}` ? string extends Char ? Known : Start<Rest, `${Known}${Char}`> : Known

/** Pairs whose known start may begin the same path as `Known`: `/v1` and `/v1/users`, not `/v1` and `/v2`. */
type Overlapping<Pairs, Known extends string> =
  Pairs extends readonly [infer Path extends string, unknown]
    ? Start<Path> extends `${Known}${string}` ? Pairs : Known extends `${Start<Path>}${string}` ? Pairs : never
    : never

/**
 * Entries by path. A path with several verbs has the union of its entries. A pattern has the union
 * of the patterns that may match the same path: TypeScript intersects the patterns that match a key, and different verbs would give `never`.
 */
type ByPath<Pairs> = {
  readonly [Item in Pairs as Item extends readonly [infer Path extends string, unknown] ? Path : never]:
    EntryOf<[OpenPairs<Item>] extends [never] ? Item : Overlapping<OpenPairs<Pairs>, Start<Item extends readonly [infer Path extends string, unknown] ? Path : never>>>
}

/**
 * Routes by path registered by `app.controller(route)`.
 *
 * @typeParam Route - Route or group.
 */
export type BuildRouteContext<Route extends AnyRouter> = ByPath<RoutePairs<'/', Route>>

/**
 * Routes by path registered by `app.group({ basePath, controllers })`.
 *
 * @typeParam Base - Base path.
 * @typeParam Controllers - Controllers registered under the base path.
 */
export type BuildRoutesContext<Base extends string, Controllers extends readonly AnyRouter[]> =
  ByPath<RoutePairs<Base, Controllers[number]>>

/**
 * Routes by path of a typed route table (`typeof app.routes`). A path with several verbs has the
 * union of its entries, told apart by `methods`.
 *
 * @typeParam T - A `Routes`.
 */
export type InferRoutesContext<T> = T extends Routes<infer Pairs> ? ByPath<Pairs> : never

/**
 * Converts a union of types into an intersection of types.
 * Useful for combining properties from multiple types into a single coalesced type.
 */
export type UnionToIntersection<U> =
  (U extends any ? (k: U) => void : never) extends ((k: infer I) => void)
    ? I
    : never
