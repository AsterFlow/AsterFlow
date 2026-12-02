import type { JWTKey } from '../controllers/JWTKey'
import type { VerifyCache } from '../controllers/VerifyCache'
import type { JWTHeaderParameters, JWTPayload, JWTVerifyOptions } from './jwt'

/** Result of `JWT.verify()`: validated payload and JOSE header. */
export interface JWTVerifyResult<Payload> {
  payload: Payload
  header: JWTHeaderParameters
}

/** Entry of the verify cache. */
export interface VerifiedToken {
  /** Signature-checked result (private copy). */
  readonly result: JWTVerifyResult<JWTPayload>
  /** Changes on `JWT.clearCache()`. */
  readonly epoch: object
  /** JWKS content that verified the token; `undefined` for a static key, which never changes. */
  readonly revision?: object
}

/** Imported keys and what derives from them, computed once. */
export interface KeyRing {
  keys: readonly JWTKey[]
  signer?: JWTKey
  /** Default allowlist: `verify.algorithms` or the `alg` of the keys (+ asymmetric ones with JWKS). */
  algorithms: ReadonlySet<string>
  canVerify: boolean
}

/** `verify()` options already merged with the defaults (cached per options object). */
export interface VerifyPlan {
  options: JWTVerifyOptions
  /** Own allowlist when the call options carry `algorithms`. */
  algorithms?: ReadonlySet<string>
  /** Bounded cache of verified tokens (only when `options.cache` > 0). */
  cache?: VerifyCache
}
