import type { JWTAlgorithmName } from './jwt'
import type { AlgorithmIdentifier, EcKeyImportParams, EcdsaParams, HmacImportParams, RsaHashedImportParams, RsaPssParams } from './webcrypto'

/** JWS algorithm family (determines the WebCrypto operation used). */
export type JWTAlgorithmFamily = 'HMAC' | 'RSA' | 'PSS' | 'ECDSA' | 'EdDSA'

/** Hash used by the JWS algorithm. */
export type JWTHashName = 'SHA-256' | 'SHA-384' | 'SHA-512'

/** WebCrypto parameters and key constraints of an `alg` (RFC 7518 §3 / RFC 8037). */
export interface AlgorithmSpec {
  /** JWS name of the algorithm (`alg`). */
  readonly name: JWTAlgorithmName
  /** Algorithm family. */
  readonly family: JWTAlgorithmFamily
  /** Compatible JWK `kty`. */
  readonly kty: 'oct' | 'RSA' | 'EC' | 'OKP'
  /** Hash used (absent in EdDSA). */
  readonly hash?: JWTHashName
  /** Curve (JWK `crv` / WebCrypto `namedCurve`). */
  readonly curve?: 'P-256' | 'P-384' | 'P-521' | 'Ed25519'
  /** Parameters of `crypto.subtle.importKey`. */
  readonly importParams: AlgorithmIdentifier | HmacImportParams | RsaHashedImportParams | EcKeyImportParams
  /** Parameters of `crypto.subtle.sign`/`verify`. */
  readonly signParams: AlgorithmIdentifier | RsaPssParams | EcdsaParams
  /** Exact signature size (ECDSA R||S and Ed25519). */
  readonly signatureLength?: number
  /** Minimum HMAC key size in bytes (= hash output, RFC 7518 §3.2). */
  readonly minKeyBytes?: number
  /** Minimum RSA modulus in bits (RFC 7518 §3.3). */
  readonly minModulusBits?: number
}
