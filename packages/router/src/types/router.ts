import type { Responders } from '@asterflow/response'
import type { Method, MethodClass } from '../controllers/Method'
import type { Router, RouterClass } from '../controllers/Router'
import type { AnyMiddleware } from './middleware'
import type { MethodKeys, MethodProps, NormalizeMethods, Route, UseInput } from './method'

/** Any node of the route tree: a `Router` or a finalized route. */
export type AnyRouter = Router<string, readonly AnyMiddleware[], Responders, readonly AnyRouter[]> | Method<MethodProps>

/** Options of `new Router(...)`. */
export type RouterOptions<
  Prefix extends string = string,
  Middlewares extends readonly AnyMiddleware[] = readonly AnyMiddleware[],
  Routes extends readonly AnyRouter[] = readonly AnyRouter[],
> = {
  name?: string
  description?: string
  path?: Prefix
  use?: Middlewares | Middlewares[number]
  /** Same as `.controller(...)` right after the constructor. */
  controllers?: Routes
}

/** Type of the constructor exported as `Router`. */
export type RouterConstructor = Omit<typeof RouterClass, 'prototype'> & {
  /** One middleware outside a list: typed like a list with it. With a list in `Use` both signatures return the same type, as `class extends Router<...>` requires. */
  new <
    const Prefix extends string = string,
    const Use extends UseInput = [],
    const Responder extends Responders = Responders,
    const Routes extends readonly AnyRouter[] = []
  >(options: Omit<RouterOptions<Prefix, readonly AnyMiddleware[], Routes>, 'use'> & { use: Use & AnyMiddleware }): Router<Prefix, Use extends readonly AnyMiddleware[] ? Use : Use extends AnyMiddleware ? readonly [Use] : never, Responder, Routes>
  new <
    const Prefix extends string = string,
    const Middlewares extends readonly AnyMiddleware[] = [],
    const Responder extends Responders = Responders,
    const Routes extends readonly AnyRouter[] = []
  >(options?: RouterOptions<Prefix, Middlewares, Routes>): Router<Prefix, Middlewares, Responder, Routes>
  readonly prototype: RouterClass<string, readonly AnyMiddleware[], Responders, readonly AnyRouter[]>
}

/** Recursively removes the trailing slashes of a literal path. */
type TrimTrailingSlashes<Path extends string> =
  Path extends `${infer Head}/` ? TrimTrailingSlashes<Head> : Path

/** Recursively removes the leading slashes of a literal path. */
type TrimLeadingSlashes<Path extends string> =
  Path extends `/${infer Tail}` ? TrimLeadingSlashes<Tail> : Path

/** Removes the route group segments (`(protected)`) of a literal path. */
export type StripRouteGroups<Path extends string> =
  Path extends `${infer Head}/${infer Tail}`
    ? Head extends `(${string})` ? StripRouteGroups<Tail> : `${Head}/${StripRouteGroups<Tail>}`
    : Path extends `(${string})` ? '' : Path

/** Route path as the runtime stores it: without route groups and without slashes at the ends. */
export type NormalizeRoutePath<Path extends string> =
  TrimLeadingSlashes<TrimTrailingSlashes<StripRouteGroups<Path>>>

/** Prefix as the runtime stores it: without route groups and without a trailing slash (`''` stays `''`). */
export type NormalizeRouterPrefix<Path extends string> =
  Path extends '' ? '' : TrimTrailingSlashes<StripRouteGroups<Path>> extends '' ? '/' : TrimTrailingSlashes<StripRouteGroups<Path>>

/** Joins prefix and subpath like `joinRoutePath` in `utils/path.ts`. */
export type JoinRouterPath<Prefix extends string, Sub extends string> =
  JoinPath<NormalizeRouterPrefix<Prefix>, NormalizeRoutePath<Sub>>

/** Joins an already normalized prefix and subpath (`''` becomes `'/'`). */
type JoinPath<Prefix extends string, Sub extends string> =
  Sub extends ''
    ? Prefix extends '' ? '/' : Prefix
    : Prefix extends '' | '/' ? `/${Sub}` : `${Prefix}/${Sub}`

/** Route created by `Router.type()`: verbs of `K` with the group middlewares and responder. */
export type RouterTypeRoute<
  K extends MethodKeys | readonly MethodKeys[],
  Middlewares extends readonly AnyMiddleware[],
  Responder extends Responders,
  Prefix extends string = string,
> = MethodClass<Route<{ mount: NormalizeRouterPrefix<Prefix>, methods: NormalizeMethods<K>, middlewares: Middlewares, responder: Responder }>>

/** Route created by `Router.path()`: path `prefix/sub` with the group middlewares and responder. */
export type RouterPathRoute<
  Prefix extends string,
  Sub extends string,
  Middlewares extends readonly AnyMiddleware[],
  Responder extends Responders,
> = MethodClass<Route<{ path: JoinRouterPath<Prefix, Sub>, mount: undefined, middlewares: Middlewares, responder: Responder }>>
