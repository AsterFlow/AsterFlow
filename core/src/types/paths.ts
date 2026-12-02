import type { NormalizeRoutePath, NormalizeRouterPrefix, RouteProps, RouterProps } from '@asterflow/router'
import type { NormalizePath } from 'url-ast'

/**
 * Joins a base path with a relative one and normalizes the result.
 *
 * @typeParam Base - Base path.
 * @typeParam Path - Relative path.
 */
export type CombinePaths<Base extends string, Path extends string> = NormalizePath<`${Base}${Path}`>

/**
 * Normalized path of a `Router` (`prefix`) or a `Method` (`path`).
 *
 * @typeParam T - Router or method.
 */
export type InferPath<T> =
  T extends { readonly [RouterProps]: { prefix: infer Prefix extends string } }
    ? CombinePaths<'/', NormalizeRouterPrefix<Prefix>>
    : T extends { readonly [RouteProps]: { path: infer Path extends string } }
      ? CombinePaths<'/', NormalizeRoutePath<Path>>
      : never
