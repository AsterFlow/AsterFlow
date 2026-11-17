import type { AnyRouter, MethodKeys, Prettify } from '@asterflow/router'
import type { Analyze, NormalizePath } from '@asterflow/url-parser'
import type { CombinePaths, InferPath } from './paths'
import type { UnionToIntersection } from './utils'

/** Entrada da rota no Reminist; `Prettify` para o hover mostrar o objeto rotulado. */
export type RouteEntry<Path extends string, Route extends AnyRouter> = Prettify<{
  readonly path: Path
  readonly route: Route
  readonly methods: Route extends { methods: infer Methods extends readonly MethodKeys[] } ? Methods : readonly MethodKeys[]
  readonly url: Analyze<Path>
}>

export type RouteHandler<Route extends AnyRouter> = Route extends { getHandler(): infer Handler } ? Handler : never

/** Retorno do handler da rota, já sem o `Promise`. */
export type RouteResponse<Route extends AnyRouter> =
  RouteHandler<Route> extends (...args: never[]) => infer Result ? Awaited<Result> : never

/**
 * Só um `Method` vira entrada própria; um `Router` expande os filhos em runtime
 * e, no tipo, cai no fallback `Record<string, RouteEntry<string, AnyRouter>>`.
 */
type RouteRecord<Path extends string, Route extends AnyRouter> =
  Route extends { getHandler(): unknown } ? { readonly [K in Path]: RouteEntry<Path, Route> } : {}

type Fallback = Record<string, RouteEntry<string, AnyRouter>>

export type BuildRouteContext<Route extends AnyRouter> =
  RouteRecord<NormalizePath<InferPath<Route>>, Route> & Fallback

export type BuildRoutesContext<Base extends string, Routes extends readonly AnyRouter[]> =
  UnionToIntersection<{ [K in keyof Routes]: RouteRecord<CombinePaths<Base, InferPath<Routes[K]>>, Routes[K]> }[number] & {}> & Fallback
