import type { AlgorithmSpec } from './algorithm'

/** Import options of `JWTKey`. */
export interface JWTKeyOptions {
  kid?: string
}

/** Type (`kty`) and curve detected from an imported key. */
export type KeyKind = { kty: AlgorithmSpec['kty'] | 'unknown', curve?: string }
