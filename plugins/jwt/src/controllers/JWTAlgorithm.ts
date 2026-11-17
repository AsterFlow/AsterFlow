import type { AlgorithmIdentifier, EcKeyImportParams, EcdsaParams, HmacImportParams, RsaHashedImportParams, RsaPssParams } from '../types/webcrypto'
import { JWTErrorCodes, type JWTAlgorithmName } from '../types/jwt'
import { JWTError } from './JWTError'

export type JWTAlgorithmFamily = 'HMAC' | 'RSA' | 'PSS' | 'ECDSA' | 'EdDSA'
export type JWTHashName = 'SHA-256' | 'SHA-384' | 'SHA-512'

/** Parâmetros WebCrypto e restrições de chave de um `alg` (RFC 7518 §3 / RFC 8037). */
export interface AlgorithmSpec {
  readonly name: JWTAlgorithmName
  readonly family: JWTAlgorithmFamily
  /** `kty` do JWK compatível. */
  readonly kty: 'oct' | 'RSA' | 'EC' | 'OKP'
  readonly hash?: JWTHashName
  /** Curva (`crv` do JWK / `namedCurve` do WebCrypto). */
  readonly curve?: 'P-256' | 'P-384' | 'P-521' | 'Ed25519'
  readonly importParams: AlgorithmIdentifier | HmacImportParams | RsaHashedImportParams | EcKeyImportParams
  readonly signParams: AlgorithmIdentifier | RsaPssParams | EcdsaParams
  /** Tamanho exato da assinatura (ECDSA R||S e Ed25519). */
  readonly signatureLength?: number
  /** Tamanho mínimo da chave HMAC em bytes (= saída do hash, RFC 7518 §3.2). */
  readonly minKeyBytes?: number
  /** Módulo RSA mínimo em bits (RFC 7518 §3.3). */
  readonly minModulusBits?: number
}

const HASH_BYTES: Record<JWTHashName, number> = { 'SHA-256': 32, 'SHA-384': 48, 'SHA-512': 64 }

/** Tabela de algoritmos: `none` não existe aqui, então nunca é aceito. */
export class JWTAlgorithm {
  static readonly TABLE: Readonly<Record<JWTAlgorithmName, AlgorithmSpec>> = Object.freeze({
    HS256: JWTAlgorithm.hmac('HS256', 'SHA-256'),
    HS384: JWTAlgorithm.hmac('HS384', 'SHA-384'),
    HS512: JWTAlgorithm.hmac('HS512', 'SHA-512'),
    RS256: JWTAlgorithm.rsa('RS256', 'SHA-256', 'RSA'),
    RS384: JWTAlgorithm.rsa('RS384', 'SHA-384', 'RSA'),
    RS512: JWTAlgorithm.rsa('RS512', 'SHA-512', 'RSA'),
    PS256: JWTAlgorithm.rsa('PS256', 'SHA-256', 'PSS'),
    PS384: JWTAlgorithm.rsa('PS384', 'SHA-384', 'PSS'),
    PS512: JWTAlgorithm.rsa('PS512', 'SHA-512', 'PSS'),
    ES256: JWTAlgorithm.ecdsa('ES256', 'SHA-256', 'P-256', 64),
    ES384: JWTAlgorithm.ecdsa('ES384', 'SHA-384', 'P-384', 96),
    ES512: JWTAlgorithm.ecdsa('ES512', 'SHA-512', 'P-521', 132),
    EdDSA: JWTAlgorithm.eddsa('EdDSA'),
    Ed25519: JWTAlgorithm.eddsa('Ed25519')
  })

  /** Spec do `alg`; desconhecido, `none` ou não-string lança `ALG_UNSUPPORTED`. */
  static get(alg: unknown): AlgorithmSpec {
    if (typeof alg !== 'string' || !Object.hasOwn(JWTAlgorithm.TABLE, alg)) {
      throw new JWTError('Unsupported algorithm', JWTErrorCodes.ALG_UNSUPPORTED)
    }
    return JWTAlgorithm.TABLE[alg as JWTAlgorithmName]
  }

  /** `EdDSA` e `Ed25519` (RFC 9864) são o mesmo algoritmo para a mesma chave. */
  static compatible(a: string, b: string): boolean {
    if (a === b) return true
    return JWTAlgorithm.ALIASES.has(a) && JWTAlgorithm.ALIASES.has(b)
  }

  /** Todos os nomes (inclui o alias). */
  static get names(): readonly JWTAlgorithmName[] {
    return Object.keys(JWTAlgorithm.TABLE) as JWTAlgorithmName[]
  }

  private static readonly ALIASES: ReadonlySet<string> = new Set(['EdDSA', 'Ed25519'])

  private static hmac(name: JWTAlgorithmName, hash: JWTHashName): AlgorithmSpec {
    return {
      name,
      family: 'HMAC',
      kty: 'oct',
      hash,
      importParams: { name: 'HMAC', hash },
      signParams: { name: 'HMAC' },
      minKeyBytes: HASH_BYTES[hash]
    }
  }

  private static rsa(name: JWTAlgorithmName, hash: JWTHashName, family: 'RSA' | 'PSS'): AlgorithmSpec {
    const webName = family === 'PSS' ? 'RSA-PSS' : 'RSASSA-PKCS1-v1_5'
    return {
      name,
      family,
      kty: 'RSA',
      hash,
      importParams: { name: webName, hash },
      // PSS: MGF1 com o mesmo hash e salt = tamanho do hash (RFC 7518 §3.5).
      signParams: family === 'PSS' ? { name: webName, saltLength: HASH_BYTES[hash] } : { name: webName },
      minModulusBits: 2048
    }
  }

  private static ecdsa(name: JWTAlgorithmName, hash: JWTHashName, curve: 'P-256' | 'P-384' | 'P-521', signatureLength: number): AlgorithmSpec {
    return {
      name,
      family: 'ECDSA',
      kty: 'EC',
      hash,
      curve,
      importParams: { name: 'ECDSA', namedCurve: curve },
      signParams: { name: 'ECDSA', hash },
      signatureLength
    }
  }

  private static eddsa(name: JWTAlgorithmName): AlgorithmSpec {
    return {
      name,
      family: 'EdDSA',
      kty: 'OKP',
      curve: 'Ed25519',
      importParams: { name: 'Ed25519' },
      signParams: { name: 'Ed25519' },
      signatureLength: 64
    }
  }
}
