import type { JsonWebKey } from '../types/webcrypto'
import {
  JWTErrorCodes,
  type JWTAlgorithmName,
  type JWTHeaderParameters,
  type JWTKeyInput,
  type JWTOptions,
  type JWTPayload,
  type JWTRegisteredPayload,
  type JWTSignOptions,
  type JWTVerifyOptions
} from '../types/jwt'
import { Base64Url } from './Base64Url'
import { JWKSet, LocalJWKSet, RemoteJWKSet } from './JWKSet'
import { JWTAlgorithm } from './JWTAlgorithm'
import { JWTClaims } from './JWTClaims'
import { JWTDuration } from './JWTDuration'
import { JWTError } from './JWTError'
import { JWTHeader } from './JWTHeader'
import { JWTKey } from './JWTKey'

const C = JWTErrorCodes

export interface JWTVerifyResult<Payload> {
  payload: Payload
  header: JWTHeaderParameters
}

/** Chaves importadas e o que deriva delas, calculado uma vez. */
interface KeyRing {
  keys: readonly JWTKey[]
  signer?: JWTKey
  /** Allowlist padrão: `verify.algorithms` ou os `alg` das chaves (+ assimétricos com JWKS). */
  algorithms: ReadonlySet<string>
  canVerify: boolean
}

/** Opções de `verify()` já mescladas com os defaults (cacheadas por objeto de opções). */
interface VerifyPlan {
  options: JWTVerifyOptions
  /** Allowlist própria quando as opções da chamada trazem `algorithms`. */
  algorithms?: ReadonlySet<string>
}

/**
 * Assina e verifica JWS compactos (RFC 7519/7515). Construção síncrona; as
 * chaves são importadas uma vez, na primeira operação ou em `ready()`.
 */
export class JWT<Payload extends object = JWTRegisteredPayload> {
  static readonly DEFAULT_MAX_TOKEN_LENGTH = 8192
  static readonly #instances = new WeakMap<object, JWT>()

  readonly #options: JWTOptions
  readonly #jwks: JWKSet | undefined
  readonly #basePlan: VerifyPlan
  /** Opções de rota são fixas: a mescla com os defaults acontece uma vez por objeto. */
  readonly #plans = new WeakMap<JWTVerifyOptions, VerifyPlan>()
  #ring: Promise<KeyRing> | undefined

  constructor(options: JWTOptions = {}) {
    // Cópia rasa: o contexto do plugin ganha outras chaves depois (`derive`).
    this.#options = { ...options }
    const { jwks, jwksOptions } = this.#options
    this.#jwks = jwks === undefined
      ? undefined
      : jwks instanceof JWKSet
        ? jwks
        : typeof jwks === 'string' || jwks instanceof URL
          ? new RemoteJWKSet(jwks, jwksOptions)
          : new LocalJWKSet(jwks)
    this.#basePlan = { options: this.#options.verify ?? {} }
  }

  /** Uma instância por objeto (contexto do plugin): `app.jwt`, `plugins.jwt` e o guard compartilham. */
  static for(context: JWTOptions): JWT {
    let instance = JWT.#instances.get(context)
    if (!instance) JWT.#instances.set(context, instance = new JWT(context))
    return instance
  }

  /** Decodifica SEM verificar a assinatura nem os claims. Nunca use o resultado para autorizar. */
  static decode<P extends object = JWTPayload>(token: string): JWTVerifyResult<P> {
    const parts = JWT.split(token, Infinity)
    return { header: JWTHeader.parse(parts[0]), payload: JWTClaims.parse(parts[1]) as P }
  }

  /** Algoritmos aceitos em `verify()` por padrão (allowlist ligada às chaves importadas). */
  async algorithms(): Promise<readonly JWTAlgorithmName[]> {
    return [...(await this.#keyRing()).algorithms] as JWTAlgorithmName[]
  }

  /** `true` se alguma chave importada (ou o JWKS) consegue verificar. */
  async canVerify(): Promise<boolean> {
    return (await this.#keyRing()).canVerify
  }

  /** Importa todas as chaves; chave inválida rejeita aqui (no `listen()` do plugin). */
  async ready(): Promise<this> {
    await this.#keyRing()
    return this
  }

  async sign(payload: Payload, options: JWTSignOptions = {}): Promise<string> {
    const { signer } = await this.#keyRing()
    if (!signer) throw new JWTError('No signing key is configured', C.SIGNING_KEY_MISSING)
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new JWTError('The payload must be a plain object', C.PAYLOAD_INVALID)
    }

    const opts = { ...this.#options.sign, ...options }
    const now = Math.floor((opts.currentDate?.() ?? new Date()).getTime() / 1000)
    const claims: JWTPayload = { iat: now, ...payload }
    if (opts.expiresIn !== undefined) claims.exp = now + JWTDuration.toSeconds(opts.expiresIn)
    if (opts.notBefore !== undefined) claims.nbf = now + JWTDuration.toSeconds(opts.notBefore)
    if (opts.issuer !== undefined) claims.iss = opts.issuer
    if (opts.audience !== undefined) claims.aud = opts.audience
    if (opts.subject !== undefined) claims.sub = opts.subject
    if (opts.jwtId !== undefined) claims.jti = opts.jwtId === true ? crypto.randomUUID() : opts.jwtId
    // Um `exp: 'soon'` assinado só falharia no `verify()`, em produção: falha aqui.
    try {
      JWTClaims.assertTypes(claims)
    } catch (cause) {
      throw new JWTError('The payload has a registered claim of the wrong type', C.PAYLOAD_INVALID, { cause })
    }

    const kid = opts.kid ?? signer.kid
    const header = { ...opts.header, alg: signer.alg, typ: opts.typ ?? 'JWT', ...(kid === undefined ? {} : { kid }) }

    let input: string
    try {
      input = `${Base64Url.encodeJSON(header)}.${Base64Url.encodeJSON(claims)}`
    } catch (cause) {
      throw new JWTError('The payload is not JSON serializable', C.PAYLOAD_INVALID, { cause })
    }
    const signature = await signer.sign(Base64Url.bytes(input))
    return `${input}.${Base64Url.encode(signature)}`
  }

  /** Verifica assinatura, cabeçalho e claims; lança `JWTError` com o motivo exato. */
  async verify(token: string, options?: JWTVerifyOptions): Promise<JWTVerifyResult<Payload>> {
    const plan = this.#plan(options)
    const opts = plan.options
    const [encodedHeader, encodedPayload, encodedSignature] = JWT.split(token, opts.maxTokenLength ?? JWT.DEFAULT_MAX_TOKEN_LENGTH)

    const ring = await this.#keyRing()
    const header = JWTHeader.parse(encodedHeader)
    JWTHeader.validate(header, { algorithms: plan.algorithms ?? ring.algorithms, typ: opts.typ, crit: opts.crit })
    const signature = Base64Url.decode(encodedSignature)
    await this.#verifySignature(ring, header, Base64Url.bytes(`${encodedHeader}.${encodedPayload}`), signature)

    // O payload só é interpretado depois da assinatura conferida.
    const payload = JWTClaims.parse(encodedPayload)
    const now = (opts.currentDate?.() ?? new Date()).getTime() / 1000
    JWTClaims.validate(payload, opts, now)
    if (opts.isRevoked && await opts.isRevoked(payload, header)) throw new JWTError('The token was revoked', C.TOKEN_REVOKED)

    return { payload: payload as Payload, header }
  }

  private static split(token: string, maxLength: number): [string, string, string] {
    if (typeof token !== 'string') throw new JWTError('The token must be a string', C.TOKEN_MALFORMED)
    if (token.length > maxLength) throw new JWTError('The token is too long', C.TOKEN_MALFORMED)
    const parts = token.split('.')
    // 5 partes = JWE (não suportado); RFC 7519 §7.2.
    if (parts.length !== 3) throw new JWTError('A JWS must have three segments', C.TOKEN_MALFORMED)
    return parts as [string, string, string]
  }

  #plan(options: JWTVerifyOptions | undefined): VerifyPlan {
    if (options === undefined) return this.#basePlan
    let plan = this.#plans.get(options)
    if (!plan) {
      plan = { options: { ...this.#options.verify, ...options } }
      if (options.algorithms) plan.algorithms = new Set(options.algorithms)
      this.#plans.set(options, plan)
    }
    return plan
  }

  /**
   * Chaves estáticas primeiro: `kid` exato, senão as sem `kid` (rotação de
   * segredos). Se nenhuma confere e há JWKS, tenta as do JWKS (rotação no IdP).
   * Só chaves do mesmo `alg` entram, e HMAC nunca vem do JWKS (que é público).
   */
  async #verifySignature(ring: KeyRing, header: JWTHeaderParameters, data: Uint8Array, signature: Uint8Array): Promise<void> {
    const kid = typeof header.kid === 'string' ? header.kid : undefined
    const compatible = ring.keys.filter((key) => key.canVerify && key.supports(header.alg))
    const exact = kid === undefined ? undefined : compatible.find((key) => key.kid === kid)
    const local = exact ? [exact] : compatible.filter((key) => key.kid === undefined || kid === undefined)
    if (await JWT.anyVerifies(local, data, signature)) return

    if (this.#jwks && JWTAlgorithm.get(header.alg).family !== 'HMAC') {
      if (await JWT.anyVerifies(await this.#jwks.getKeys(header), data, signature)) return
      throw new JWTError('Invalid signature', C.SIGNATURE_INVALID)
    }
    if (local.length === 0) throw new JWTError('No key matches the token', C.KEY_NOT_FOUND)
    throw new JWTError('Invalid signature', C.SIGNATURE_INVALID)
  }

  private static async anyVerifies(keys: readonly JWTKey[], data: Uint8Array, signature: Uint8Array): Promise<boolean> {
    for (const key of keys) {
      if (await key.verify(data, signature)) return true
    }
    return false
  }

  #keyRing(): Promise<KeyRing> {
    this.#ring ??= this.#loadKeys()
    return this.#ring
  }

  /** Importa as chaves e deriva, uma vez, o assinante, a allowlist e `canVerify`. */
  async #loadKeys(): Promise<KeyRing> {
    const { secret, privateKey, publicKey, algorithm, verify } = this.#options
    const kid = this.#options.sign?.kid
    const hmac = algorithm !== undefined && JWTAlgorithm.get(algorithm).family === 'HMAC'
    const keys: JWTKey[] = []

    if (secret !== undefined) {
      // `{ secret, algorithm: 'RS256' }` sem par de chaves é engano: não vira HS256 em silêncio.
      if (algorithm !== undefined && !hmac && privateKey === undefined && publicKey === undefined) {
        throw new JWTError(`A secret cannot be used with ${algorithm}`, C.KEY_ALG_MISMATCH)
      }
      keys.push(await JWTKey.fromSecret(secret, hmac ? algorithm : 'HS256', { kid }))
    }
    if (privateKey !== undefined) keys.push(await JWTKey.import(privateKey, JWT.keyAlgorithm(privateKey, algorithm), { kid }))
    if (publicKey !== undefined) keys.push(await JWTKey.import(publicKey, JWT.keyAlgorithm(publicKey, algorithm), { kid }))
    keys.push(...this.#options.keys ?? [])

    const signers = keys.filter((key) => key.canSign)
    const signer = algorithm === undefined ? signers[0] : signers.find((key) => key.supports(algorithm))
    if (algorithm !== undefined && signers.length > 0 && !signer) {
      throw new JWTError(`No signing key is bound to ${algorithm}`, C.KEY_ALG_MISMATCH)
    }

    const verifiers = keys.filter((key) => key.canVerify)
    const algorithms = new Set<string>(verify?.algorithms)
    if (!verify?.algorithms) {
      for (const name of JWTAlgorithm.names) {
        const family = JWTAlgorithm.get(name).family
        if (verifiers.some((key) => key.supports(name)) || (this.#jwks && family !== 'HMAC')) algorithms.add(name)
      }
    }
    return { keys, signer, algorithms, canVerify: verifiers.length > 0 || this.#jwks !== undefined }
  }

  /** `alg` de uma chave assimétrica: `algorithm` da config ou o `alg` do JWK. */
  private static keyAlgorithm(input: JWTKeyInput, algorithm: JWTAlgorithmName | undefined): JWTAlgorithmName {
    const alg = algorithm ?? JWT.jwkAlgorithm(input)
    if (alg === undefined) throw new JWTError('Set `algorithm` to use privateKey/publicKey', C.KEY_INVALID)
    return alg
  }

  /** `alg` declarado por um JWK (outros formatos não carregam algoritmo). */
  private static jwkAlgorithm(input: JWTKeyInput): JWTAlgorithmName | undefined {
    if (typeof input !== 'object' || input instanceof Uint8Array || input instanceof CryptoKey) return undefined
    return (input as JsonWebKey).alg as JWTAlgorithmName | undefined
  }
}
