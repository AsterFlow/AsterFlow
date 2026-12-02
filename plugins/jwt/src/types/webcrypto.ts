import type { webcrypto } from 'node:crypto'

/** WebCrypto `JsonWebKey` (via `node:crypto`; the tsconfig does not load the DOM lib). */
export type JsonWebKey = webcrypto.JsonWebKey
/** WebCrypto `AlgorithmIdentifier` (via `node:crypto`). */
export type AlgorithmIdentifier = webcrypto.AlgorithmIdentifier
/** WebCrypto `HmacImportParams` (via `node:crypto`). */
export type HmacImportParams = webcrypto.HmacImportParams
/** WebCrypto `RsaHashedImportParams` (via `node:crypto`). */
export type RsaHashedImportParams = webcrypto.RsaHashedImportParams
/** WebCrypto `EcKeyImportParams` (via `node:crypto`). */
export type EcKeyImportParams = webcrypto.EcKeyImportParams
/** WebCrypto `RsaPssParams` (via `node:crypto`). */
export type RsaPssParams = webcrypto.RsaPssParams
/** WebCrypto `EcdsaParams` (via `node:crypto`). */
export type EcdsaParams = webcrypto.EcdsaParams
/** WebCrypto `HmacKeyAlgorithm` (via `node:crypto`). */
export type HmacKeyAlgorithm = webcrypto.HmacKeyAlgorithm
/** WebCrypto `RsaHashedKeyAlgorithm` (via `node:crypto`). */
export type RsaHashedKeyAlgorithm = webcrypto.RsaHashedKeyAlgorithm
/** WebCrypto `EcKeyAlgorithm` (via `node:crypto`). */
export type EcKeyAlgorithm = webcrypto.EcKeyAlgorithm
/** WebCrypto `KeyType` (via `node:crypto`). */
export type KeyType = webcrypto.KeyType
/** WebCrypto `KeyUsage` (via `node:crypto`). */
export type KeyUsage = webcrypto.KeyUsage
