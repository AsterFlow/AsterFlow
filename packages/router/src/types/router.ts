import type { Method } from '../controllers/Method'
import type { Router } from '../controllers/Router'
import type { AnyMiddleware } from './mindleware'
import type { MethodProps } from './method'

export type AnyRouter = Router<string, readonly AnyMiddleware[]> | Method<MethodProps>

export type RouterOptions<
  Prefix extends string = string,
  Middlewares extends readonly AnyMiddleware[] = readonly AnyMiddleware[],
> = {
  name?: string
  description?: string
  path?: Prefix
  use?: Middlewares | Middlewares[number]
}

type TrimTrailingSlashes<Path extends string> =
  Path extends `${infer Head}/` ? TrimTrailingSlashes<Head> : Path

type TrimLeadingSlashes<Path extends string> =
  Path extends `/${infer Tail}` ? TrimLeadingSlashes<Tail> : Path

/** Remove os segmentos de route group (`(protected)`) de um path literal. */
export type StripRouteGroups<Path extends string> =
  Path extends `${infer Head}/${infer Tail}`
    ? Head extends `(${string})` ? StripRouteGroups<Tail> : `${Head}/${StripRouteGroups<Tail>}`
    : Path extends `(${string})` ? '' : Path

/** Path de rota como o runtime guarda: sem route groups e sem barras nas pontas. */
export type NormalizeRoutePath<Path extends string> =
  TrimLeadingSlashes<TrimTrailingSlashes<StripRouteGroups<Path>>>

/** Prefixo como o runtime guarda: sem route groups e sem barra final (`''` fica `''`). */
export type NormalizeRouterPrefix<Path extends string> =
  Path extends '' ? '' : TrimTrailingSlashes<StripRouteGroups<Path>> extends '' ? '/' : TrimTrailingSlashes<StripRouteGroups<Path>>

/** Junta prefixo e subcaminho como `joinRoutePath` em `utils/path.ts`. */
export type JoinRouterPath<Prefix extends string, Sub extends string> =
  JoinPath<NormalizeRouterPrefix<Prefix>, NormalizeRoutePath<Sub>>

type JoinPath<Prefix extends string, Sub extends string> =
  Sub extends ''
    ? Prefix extends '' ? '/' : Prefix
    : Prefix extends '' | '/' ? `/${Sub}` : `${Prefix}/${Sub}`
