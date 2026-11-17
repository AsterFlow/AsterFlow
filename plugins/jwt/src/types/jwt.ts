import type { JsonWebKey } from './webcrypto'
import type { Runtime } from '@asterflow/adapter'
import type { AsterRequest } from '@asterflow/request'
import type { JWKSet, RemoteJWKSetOptions } from '../controllers/JWKSet'
import type { JWTKey } from '../controllers/JWTKey'

/** Claims registrados (RFC 7519 §4.1) + escopo (RFC 9068 / RFC 8693) e claims privados. */
export interface JWTPayload {
  iss?: string
  sub?: string
  aud?: string | string[]
  exp?: number
  nbf?: number
  iat?: number
  jti?: string
  /** Escopos separados por espaço (RFC 9068 §2.2.3) ou array. */
  scope?: string | string[]
  /** Escopos em array (Okta/Azure AD). */
  scp?: string | string[]
  [claim: string]: unknown
}

/** Algoritmos JWS suportados (RFC 7518 + RFC 8037 + RFC 9864). `none` nunca é aceito. */
export type JWTAlgorithmName =
  | 'HS256' | 'HS384' | 'HS512'
  | 'RS256' | 'RS384' | 'RS512'
  | 'PS256' | 'PS384' | 'PS512'
  | 'ES256' | 'ES384' | 'ES512'
  | 'EdDSA' | 'Ed25519'

/** Cabeçalho JOSE (RFC 7515 §4.1). */
export interface JWTHeaderParameters {
  alg: JWTAlgorithmName
  typ?: string
  kid?: string
  cty?: string
  crit?: string[]
  [param: string]: unknown
}

/**
 * Registro global do payload, aumentado pelo usuário:
 * `declare module '@asterflow/jwt' { interface JWTRegister { payload: MyClaims } }`.
 */
export interface JWTRegister {}

/** Payload de um registro (`{ payload: P }`), ou `JWTPayload` se não houver. */
export type JWTResolvePayload<Register> = Register extends { payload: infer P extends object } ? P : JWTPayload

/** Payload efetivo: o tipo de `JWTRegister['payload']` ou `JWTPayload`. */
export type JWTRegisteredPayload = JWTResolvePayload<JWTRegister>

/** Chave aceita na config: string (PEM se começar com `-----BEGIN`, senão segredo UTF-8), bytes, JWK ou `CryptoKey`. */
export type JWTKeyInput = string | Uint8Array | JsonWebKey | CryptoKey

/**
 * Duração em segundos (`900`) ou com unidade (`'15m'`, `'1.5h'`, `'7d'`, `'1w'`).
 * O `${number}` do TypeScript é mais largo que o formato aceito (deixa passar
 * `'15 m'`, `'1e3s'`, `'0x10s'`); o runtime só aceita decimal sem espaço.
 */
export type JWTDurationInput = number | `${number}${'s' | 'm' | 'h' | 'd' | 'w'}`

export interface JWTSignOptions {
  /** Define `exp` = agora + duração. */
  expiresIn?: JWTDurationInput
  /** Define `nbf` = agora + duração. */
  notBefore?: JWTDurationInput
  issuer?: string
  audience?: string | string[]
  subject?: string
  /** `true` gera um UUID v4. */
  jwtId?: string | true
  /** Sobrescreve o `kid` da chave de assinatura. */
  kid?: string
  /** `typ` do cabeçalho (padrão `'JWT'`). */
  typ?: string
  /** Parâmetros extras do cabeçalho (não sobrescrevem `alg`). */
  header?: Record<string, unknown>
  /** Relógio injetável para `iat`/`exp`/`nbf` (testes), como `verify.currentDate`. */
  currentDate?: () => Date
}

export interface JWTVerifyOptions {
  /** Allowlist explícita; o padrão são os algoritmos das chaves configuradas. */
  algorithms?: readonly JWTAlgorithmName[]
  issuer?: string | readonly string[]
  audience?: string | readonly string[]
  /**
   * Sem `audience` configurado, rejeita (`CLAIM_INVALID`) tokens que trazem
   * `aud` (RFC 7519 §4.1.3): um token emitido para outro serviço não é aceito
   * aqui (RFC 8725 §3.9). Padrão `true`; `false` só para emissores legados.
   */
  strictAudience?: boolean
  subject?: string
  /** `typ` esperado (RFC 8725 §3.11), comparado sem caixa e sem o prefixo `application/`. */
  typ?: string
  /** Idade máxima a partir de `iat`. */
  maxAge?: JWTDurationInput
  /** Tolerância de relógio em segundos (padrão 0). */
  clockTolerance?: number
  /** Claims obrigatórios (padrão `['exp']`). */
  requiredClaims?: readonly string[]
  /** Extensões `crit` entendidas pela aplicação (`{ name: true }`). */
  crit?: Readonly<Record<string, boolean>>
  /** Tamanho máximo do token (padrão 8192), checado antes de qualquer decodificação. */
  maxTokenLength?: number
  /** Relógio injetável (testes). */
  currentDate?: () => Date
  /** Revogação: `true` rejeita o token (`TOKEN_REVOKED`). */
  isRevoked?(payload: JWTPayload, header: JWTHeaderParameters): boolean | Promise<boolean>
}

export interface JWTOptions {
  /** Segredo HMAC (>= 32/48/64 bytes para HS256/384/512). */
  secret?: string | Uint8Array
  /** Chave privada (PEM PKCS8, JWK ou `CryptoKey`): assina e verifica. */
  privateKey?: JWTKeyInput
  /** Chave pública (PEM SPKI, JWK ou `CryptoKey`): só verifica. */
  publicKey?: JWTKeyInput
  /** Chaves já importadas (rotação por `kid`). */
  keys?: readonly JWTKey[]
  /** JWKS: URL remota, um `JWKSet` ou um objeto `{ keys: [...] }`. */
  jwks?: string | URL | JWKSet | { keys: JsonWebKey[] }
  /** Opções do JWKS remoto quando `jwks` é uma URL. */
  jwksOptions?: RemoteJWKSetOptions
  /** Algoritmo de assinatura (padrão `HS256` com `secret`). */
  algorithm?: JWTAlgorithmName
  /** Defaults de `sign()`. */
  sign?: JWTSignOptions
  /** Defaults de `verify()`. */
  verify?: JWTVerifyOptions
}

/**
 * Config do plugin. Atenção: o core funde o contexto de TODOS os plugins no
 * objeto `plugins` dos handlers, então chaves como `secret`/`cookie`/`verify`
 * podem colidir com as de outros plugins lá (o guard usa o próprio contexto e
 * não é afetado). Veja o README.
 */
export interface JWTPluginConfig extends JWTOptions {
  /** Nome do cookie lido quando não há `Authorization` (padrão `false`: desligado). */
  cookie: string | false
  /** `realm` do desafio `WWW-Authenticate` (padrão `'api'`). */
  realm: string
}

export const DEFAULT_JWT_CONFIG: JWTPluginConfig = {
  cookie: false,
  realm: 'api'
}

/** Opções de `.jwt(options)` numa rota. */
export interface JWTRouteOptions<P extends object = JWTRegisteredPayload> {
  /** Sem token o handler roda com `request.jwt` `undefined`; token inválido continua 401. */
  optional?: boolean
  /** Escopos exigidos (todos); faltando algum, 403 `insufficient_scope`. */
  scopes?: readonly string[]
  /** Autorização extra: `false` (ou exceção) responde 403. */
  authorize?(payload: P, request: AsterRequest<Runtime>): boolean | Promise<boolean>
  /** Sobrescritas de `verify()` só nesta rota (ex.: `audience`). */
  verify?: JWTVerifyOptions
  /** Cookie desta rota (sobrescreve o do plugin; `false` desliga). */
  cookie?: string | false
}

export const JWTErrorCodes = {
  TOKEN_MISSING: 'TOKEN_MISSING',
  TOKEN_MALFORMED: 'TOKEN_MALFORMED',
  ALG_NOT_ALLOWED: 'ALG_NOT_ALLOWED',
  ALG_UNSUPPORTED: 'ALG_UNSUPPORTED',
  SIGNATURE_INVALID: 'SIGNATURE_INVALID',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  TOKEN_NOT_YET_VALID: 'TOKEN_NOT_YET_VALID',
  TOKEN_TOO_OLD: 'TOKEN_TOO_OLD',
  CLAIM_MISSING: 'CLAIM_MISSING',
  CLAIM_INVALID: 'CLAIM_INVALID',
  TYP_INVALID: 'TYP_INVALID',
  CRIT_UNSUPPORTED: 'CRIT_UNSUPPORTED',
  TOKEN_REVOKED: 'TOKEN_REVOKED',
  KEY_NOT_FOUND: 'KEY_NOT_FOUND',
  JWKS_MULTIPLE_KEYS: 'JWKS_MULTIPLE_KEYS',
  JWKS_UNAVAILABLE: 'JWKS_UNAVAILABLE',
  INVALID_REQUEST: 'INVALID_REQUEST',
  INSUFFICIENT_SCOPE: 'INSUFFICIENT_SCOPE',
  FORBIDDEN: 'FORBIDDEN',
  KEY_INVALID: 'KEY_INVALID',
  KEY_TOO_SHORT: 'KEY_TOO_SHORT',
  KEY_ALG_MISMATCH: 'KEY_ALG_MISMATCH',
  SIGNING_KEY_MISSING: 'SIGNING_KEY_MISSING',
  PAYLOAD_INVALID: 'PAYLOAD_INVALID',
  INTERNAL: 'INTERNAL'
} as const

export type JWTErrorCode = typeof JWTErrorCodes[keyof typeof JWTErrorCodes]

/** Código público (corpo HTTP): grosso de propósito, nunca revela o motivo exato. */
export type JWTPublicCode =
  | 'TOKEN_MISSING'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_INVALID'
  | 'INVALID_REQUEST'
  | 'INSUFFICIENT_SCOPE'
  | 'FORBIDDEN'
  | 'JWKS_UNAVAILABLE'
  | 'INTERNAL'
