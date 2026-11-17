import type { NormalizeRoutePath, NormalizeRouterPrefix } from '@asterflow/router'
import type { NormalizePath } from '@asterflow/url-parser'

/** Junta um path base com um relativo e normaliza o resultado. */
export type CombinePaths<Base extends string, Path extends string> = NormalizePath<`${Base}${Path}`>

/** Path normalizado de um `Router` (`prefix`) ou `Method` (`path`). */
export type InferPath<T> =
  T extends { prefix: infer Prefix extends string }
    ? CombinePaths<'/', NormalizeRouterPrefix<Prefix>>
    : T extends { path: infer Path extends string }
      ? CombinePaths<'/', NormalizeRoutePath<Path>>
      : never
