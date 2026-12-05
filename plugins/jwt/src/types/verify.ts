import type { CryptoKey } from 'jose'
import type { JWTAlgorithmName, JWTHeaderParameters } from './jwt'

/** Result of `JWT.verify()`: validated payload and JOSE header. */
export interface JWTVerifyResult<Payload> {
  payload: Payload
  header: JWTHeaderParameters
}

/** Imported keys and what derives from them, computed once. */
export interface KeyRing {
  secret?: Uint8Array
  privateKey?: CryptoKey
  publicKey?: CryptoKey
  /** `kid` of the static key pair (`sign.kid`). */
  kid?: string
  /** Algorithm used by `sign()`. */
  signer?: JWTAlgorithmName
  /** Default allowlist of `verify()`; `undefined` lets `jose` match each JWKS key. */
  algorithms?: JWTAlgorithmName[]
}
