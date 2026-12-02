import type { CorsOriginMatcher } from './cors'

/** Normalized form of `origin`. */
export type OriginRule =
  | { kind: 'any' }
  | { kind: 'reflect' }
  | { kind: 'list', exact: ReadonlySet<string>, patterns: readonly RegExp[] }
  | { kind: 'matcher', matcher: CorsOriginMatcher }
