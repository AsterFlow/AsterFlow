import type { webcrypto } from 'node:crypto'

// Tipos WebCrypto via `node:crypto` (o tsconfig não carrega a lib DOM).
export type JsonWebKey = webcrypto.JsonWebKey
export type AlgorithmIdentifier = webcrypto.AlgorithmIdentifier
export type HmacImportParams = webcrypto.HmacImportParams
export type RsaHashedImportParams = webcrypto.RsaHashedImportParams
export type EcKeyImportParams = webcrypto.EcKeyImportParams
export type RsaPssParams = webcrypto.RsaPssParams
export type EcdsaParams = webcrypto.EcdsaParams
export type HmacKeyAlgorithm = webcrypto.HmacKeyAlgorithm
export type RsaHashedKeyAlgorithm = webcrypto.RsaHashedKeyAlgorithm
export type EcKeyAlgorithm = webcrypto.EcKeyAlgorithm
export type KeyType = webcrypto.KeyType
export type KeyUsage = webcrypto.KeyUsage
