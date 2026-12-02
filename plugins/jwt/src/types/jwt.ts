import type { JsonWebKey } from './webcrypto'
import type { AnyAsterRequest } from '@asterflow/request'
import type { JWKSet } from '../controllers/JWKSet'
import type { RemoteJWKSetOptions } from './jwks'
import type { JWTKey } from '../controllers/JWTKey'
import type { JWT } from '../controllers/JWT'
import type { Prettify } from '@asterflow/router'
import type { AnyAsterflow } from 'asterflow'

/** Registered claims (RFC 7519 §4.1) + scope (RFC 9068 / RFC 8693) and private claims. */
export interface JWTPayload {
  iss?: string
  sub?: string
  aud?: string | string[]
  exp?: number
  nbf?: number
  iat?: number
  jti?: string
  /** Space-separated scopes (RFC 9068 §2.2.3) or an array. */
  scope?: string | string[]
  /** Scopes as an array (Okta/Azure AD). */
  scp?: string | string[]
  [claim: string]: unknown
}

/** Supported JWS algorithms (RFC 7518 + RFC 8037 + RFC 9864). `none` is never accepted. */
export type JWTAlgorithmName =
  | 'HS256' | 'HS384' | 'HS512'
  | 'RS256' | 'RS384' | 'RS512'
  | 'PS256' | 'PS384' | 'PS512'
  | 'ES256' | 'ES384' | 'ES512'
  | 'EdDSA' | 'Ed25519'

/** JOSE header (RFC 7515 §4.1). */
export interface JWTHeaderParameters {
  alg: JWTAlgorithmName
  typ?: string
  kid?: string
  cty?: string
  crit?: string[]
  [param: string]: unknown
}

/**
 * Global payload registry, augmented by the user:
 * `declare module '@asterflow/jwt' { interface JWTRegister { payload: MyClaims } }`.
 */
export interface JWTRegister {}

/** Payload of a registry (`{ payload: P }`), or `JWTPayload` if there is none. */
export type JWTResolvePayload<Register> = Register extends { payload: infer P extends object } ? P : JWTPayload

/** Effective payload: the type of `JWTRegister['payload']` or `JWTPayload`. */
export type JWTRegisteredPayload = JWTResolvePayload<JWTRegister>

/** Key accepted in the config: string (PEM if it starts with `-----BEGIN`, otherwise a UTF-8 secret), bytes, JWK or `CryptoKey`. */
export type JWTKeyInput = string | Uint8Array | JsonWebKey | CryptoKey

/**
 * Duration in seconds (`900`) or with a unit (`'15m'`, `'1.5h'`, `'7d'`, `'1w'`).
 * TypeScript's `${number}` is wider than the accepted format (it lets
 * `'15 m'`, `'1e3s'`, `'0x10s'` through); the runtime only accepts decimals without spaces.
 */
export type JWTDurationInput = number | `${number}${'s' | 'm' | 'h' | 'd' | 'w'}`

/** Options of `JWT.sign()` (registered claims and header). */
export interface JWTSignOptions {
  /** Sets `exp` = now + duration. */
  expiresIn?: JWTDurationInput
  /** Sets `nbf` = now + duration. */
  notBefore?: JWTDurationInput
  issuer?: string
  audience?: string | string[]
  subject?: string
  /** `true` generates a UUID v4. */
  jwtId?: string | true
  /**
   * `kid` of the signing key. As an instance default it names the key that signs (`secret`
   * or `privateKey`); a `publicKey` kept for rotation keeps its own `kid`.
   */
  kid?: string
  /** Header `typ` (default `'JWT'`). */
  typ?: string
  /** Extra header parameters (they do not override `alg`). */
  header?: Record<string, unknown>
  /** Injectable clock for `iat`/`exp`/`nbf` (tests), like `verify.currentDate`. */
  currentDate?: () => Date
}

/** Options of `JWT.verify()` (algorithms, expected claims, tolerance and revocation). */
export interface JWTVerifyOptions {
  /** Explicit allowlist; the default is the algorithms of the configured keys. */
  algorithms?: readonly JWTAlgorithmName[]
  issuer?: string | readonly string[]
  audience?: string | readonly string[]
  /**
   * Without a configured `audience`, rejects (`CLAIM_INVALID`) tokens that carry
   * `aud` (RFC 7519 §4.1.3): a token issued for another service is not accepted
   * here (RFC 8725 §3.9). Default `true`; `false` only for legacy issuers.
   */
  strictAudience?: boolean
  subject?: string
  /** Expected `typ` (RFC 8725 §3.11), compared case-insensitively and without the `application/` prefix. */
  typ?: string
  /** Maximum age since `iat`. */
  maxAge?: JWTDurationInput
  /** Clock tolerance in seconds (default 0). */
  clockTolerance?: number
  /** Required claims (default `['exp']`). `sign()` on the same instance refuses a token without them. */
  requiredClaims?: readonly string[]
  /** `crit` extensions understood by the application (`{ name: true }`). */
  crit?: Readonly<Record<string, boolean>>
  /** Maximum token size (default 8192), checked before any decoding. */
  maxTokenLength?: number
  /** Injectable clock (tests). */
  currentDate?: () => Date
  /**
   * Opt-in verify cache: maximum number of verified tokens kept (default `0`, off).
   * A hit skips decoding and the signature check but still re-validates the claims
   * (`exp`, `nbf`, `maxAge`, ...) and calls `isRevoked`. Each options object (the
   * instance defaults or one route's `verify`) has its own cache. A token verified by a
   * JWKS leaves the cache when the set is refreshed, so a key withdrawn at the IdP stops
   * working as soon as it does without the cache. `jwt.clearCache()` empties every cache.
   */
  cache?: number
  /** Revocation: `true` rejects the token (`TOKEN_REVOKED`). */
  isRevoked?(payload: JWTPayload, header: JWTHeaderParameters): boolean | Promise<boolean>
}

/** Configuration of a `JWT` instance: keys and signing/verification defaults. */
export interface JWTOptions {
  /** HMAC secret (>= 32/48/64 bytes for HS256/384/512). */
  secret?: string | Uint8Array
  /** Private key (PKCS8 PEM, JWK or `CryptoKey`): signs and verifies. */
  privateKey?: JWTKeyInput
  /** Public key (SPKI PEM, JWK or `CryptoKey`): only verifies. */
  publicKey?: JWTKeyInput
  /** Already imported keys (rotation by `kid`). */
  keys?: readonly JWTKey[]
  /** JWKS: a remote URL, a `JWKSet` or a `{ keys: [...] }` object. */
  jwks?: string | URL | JWKSet | { keys: JsonWebKey[] }
  /** Options of the remote JWKS when `jwks` is a URL. */
  jwksOptions?: RemoteJWKSetOptions
  /** Signing algorithm (default `HS256` with `secret`). */
  algorithm?: JWTAlgorithmName
  /** Defaults of `sign()`. */
  sign?: JWTSignOptions
  /** Defaults of `verify()`. */
  verify?: JWTVerifyOptions
}

/** Plugin config. It never reaches the `plugins` object of the handlers: use `app.jwt` or `app.plugin(jwtPlugin)`. */
export interface JWTPluginConfig extends JWTOptions {
  /** Name of the cookie read when there is no `Authorization` (default `false`: off). */
  cookie: string | false
  /** `realm` of the `WWW-Authenticate` challenge (default `'api'`). */
  realm: string
}

/** Props of the `jwtPlugin` (explicit type: the emitted `.d.ts` references named types). */
export type JWTPluginProps = {
  /** Plugin name. */
  path: 'jwt'
  /** Config with defaults (`DEFAULT_JWT_CONFIG`). */
  config: Prettify<JWTPluginConfig>
  /** Any AsterFlow app. */
  instance: AnyAsterflow
  /** `app.jwt`: the `JWT` instance of the context. */
  extension: { jwt: JWT<JWTPayload> }
  /** Static plugin metadata. */
  decorate: { creator: string, version: string }
  /** `app.plugin(jwtPlugin).jwt`: the same `JWT` instance, with the keys imported. */
  derive: { jwt: JWT<JWTPayload> }
}

/** Options of `.jwt(options)` on a route. */
export interface JWTRouteOptions<P extends object = JWTRegisteredPayload> {
  /** Without a token the handler runs with `request.jwt` `undefined`; an invalid token is still 401. */
  optional?: boolean
  /** Required scopes (all of them); if one is missing, 403 `insufficient_scope`. */
  scopes?: readonly string[]
  /** Extra authorization: anything other than `true` answers 403; an exception is a server failure (500 `INTERNAL`, logged). */
  authorize?(payload: P, request: AnyAsterRequest): boolean | Promise<boolean>
  /** `verify()` overrides only on this route (e.g. `audience`). */
  verify?: JWTVerifyOptions
  /** Cookie of this route (overrides the plugin one; `false` turns it off). */
  cookie?: string | false
}

/** Public code (HTTP body): coarse on purpose, never reveals the exact reason. */
export type JWTPublicCode =
  | 'TOKEN_MISSING'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_INVALID'
  | 'INVALID_REQUEST'
  | 'INSUFFICIENT_SCOPE'
  | 'FORBIDDEN'
  | 'JWKS_UNAVAILABLE'
  | 'INTERNAL'
