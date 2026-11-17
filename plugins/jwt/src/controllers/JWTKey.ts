import type { EcKeyAlgorithm, EcKeyImportParams, HmacKeyAlgorithm, JsonWebKey, KeyType, KeyUsage, RsaHashedImportParams, RsaHashedKeyAlgorithm } from '../types/webcrypto'
import { JWTErrorCodes, type JWTAlgorithmName, type JWTKeyInput } from '../types/jwt'
import { JWTAlgorithm, type AlgorithmSpec } from './JWTAlgorithm'
import { JWTError } from './JWTError'

export interface JWTKeyOptions {
  kid?: string
}

type KeyKind = { kty: AlgorithmSpec['kty'] | 'unknown', curve?: string }

const C = JWTErrorCodes
const PUBLIC_MEMBERS = ['kty', 'n', 'e', 'crv', 'x', 'y'] as const
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'] as const

/** OIDs (DER) que identificam o tipo de chave dentro de um SPKI/PKCS8. */
const OIDS: readonly [bytes: number[], kind: KeyKind][] = [
  [[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01], { kty: 'RSA' }],
  [[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0a], { kty: 'RSA' }],
  [[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07], { kty: 'EC', curve: 'P-256' }],
  [[0x2b, 0x81, 0x04, 0x00, 0x22], { kty: 'EC', curve: 'P-384' }],
  [[0x2b, 0x81, 0x04, 0x00, 0x23], { kty: 'EC', curve: 'P-521' }],
  [[0x06, 0x03, 0x2b, 0x65, 0x70], { kty: 'OKP', curve: 'Ed25519' }]
]

/**
 * Chave ligada a UM algoritmo (RFC 8725 §3.1): HMAC nunca é verificado com uma
 * chave assimétrica, um PEM nunca vira segredo HMAC e a curva/tamanho são
 * checados na importação. Chaves privadas guardam a pública derivada para verificar.
 */
export class JWTKey {
  /** `usages` exigidos por tipo de `CryptoKey` (o segredo assina e verifica). */
  static readonly USAGES: Readonly<Record<KeyType, readonly KeyUsage[]>> = { secret: ['sign', 'verify'], public: ['verify'], private: ['sign'] }

  readonly alg: JWTAlgorithmName
  /** Spec guardada: `sign()`/`verify()` não consultam a tabela a cada chamada. */
  readonly #spec: AlgorithmSpec

  private constructor(
    spec: AlgorithmSpec,
    readonly kid: string | undefined,
    readonly signingKey: CryptoKey | undefined,
    readonly verifyingKey: CryptoKey | undefined
  ) {
    this.#spec = spec
    this.alg = spec.name
  }

  get canSign(): boolean {
    return this.signingKey !== undefined
  }

  get canVerify(): boolean {
    return this.verifyingKey !== undefined
  }

  /** Segredo HMAC (string UTF-8 ou bytes) com no mínimo o tamanho do hash. */
  static async fromSecret(secret: string | Uint8Array, alg: JWTAlgorithmName = 'HS256', options: JWTKeyOptions = {}): Promise<JWTKey> {
    const spec = JWTAlgorithm.get(alg)
    if (spec.family !== 'HMAC') throw new JWTError(`A secret cannot be used with ${alg}`, C.KEY_ALG_MISMATCH)
    if (typeof secret === 'string' && secret.trimStart().startsWith('-----BEGIN')) {
      throw new JWTError('A PEM key cannot be used as an HMAC secret', C.KEY_INVALID)
    }
    const bytes = typeof secret === 'string' ? new TextEncoder().encode(secret) : secret
    if (bytes.byteLength < spec.minKeyBytes!) {
      throw new JWTError(`${alg} needs a secret of at least ${spec.minKeyBytes} bytes`, C.KEY_TOO_SHORT)
    }
    const key = await crypto.subtle.importKey('raw', bytes, spec.importParams, false, ['sign', 'verify'])
    return new JWTKey(spec, options.kid, key, key)
  }

  /** PEM SPKI (`PUBLIC KEY`) ou PKCS8 (`PRIVATE KEY`). */
  static async fromPEM(pem: string, alg: JWTAlgorithmName, options: JWTKeyOptions = {}): Promise<JWTKey> {
    const spec = JWTAlgorithm.get(alg)
    if (spec.family === 'HMAC') throw new JWTError(`A PEM key cannot be used with ${alg}`, C.KEY_ALG_MISMATCH)

    const match = /^-----BEGIN (PUBLIC|PRIVATE) KEY-----([A-Za-z0-9+/=\s]+)-----END \1 KEY-----$/.exec(pem.trim())
    if (!match) throw new JWTError('Expected a PEM "PUBLIC KEY" (SPKI) or "PRIVATE KEY" (PKCS8)', C.KEY_INVALID)
    const der = new Uint8Array(Buffer.from(match[2]!.replace(/\s+/g, ''), 'base64'))
    JWTKey.assertKind(JWTKey.detect(der), spec)

    try {
      if (match[1] === 'PUBLIC') {
        const verify = await crypto.subtle.importKey('spki', der, spec.importParams, false, ['verify'])
        return JWTKey.checked(spec, options.kid, undefined, verify)
      }
      // Importação extraível só para derivar a pública; a guardada não é extraível.
      const extractable = await crypto.subtle.importKey('pkcs8', der, spec.importParams, true, ['sign'])
      const publicJwk = JWTKey.pick(await crypto.subtle.exportKey('jwk', extractable), PUBLIC_MEMBERS)
      const sign = await crypto.subtle.importKey('pkcs8', der, spec.importParams, false, ['sign'])
      const verify = await crypto.subtle.importKey('jwk', publicJwk, spec.importParams, false, ['verify'])
      return JWTKey.checked(spec, options.kid, sign, verify)
    } catch (cause) {
      throw JWTKey.wrap(cause)
    }
  }

  /** JWK (RFC 7517); `alg` vem do argumento ou do próprio JWK e precisa bater com `kty`/`crv`. */
  static async fromJWK(jwk: JsonWebKey & { kid?: string }, alg?: JWTAlgorithmName, options: JWTKeyOptions = {}): Promise<JWTKey> {
    if (typeof jwk !== 'object' || jwk === null) throw new JWTError('JWK must be an object', C.KEY_INVALID)
    const resolved = alg ?? jwk.alg
    if (resolved === undefined) throw new JWTError('The JWK has no "alg"; pass the algorithm explicitly', C.KEY_INVALID)
    if (alg !== undefined && jwk.alg !== undefined && !JWTAlgorithm.compatible(alg, jwk.alg)) {
      throw new JWTError(`The JWK is bound to ${jwk.alg}, not ${alg}`, C.KEY_ALG_MISMATCH)
    }
    const spec = JWTAlgorithm.get(resolved)
    JWTKey.assertKind({ kty: (jwk.kty ?? 'unknown') as KeyKind['kty'], curve: jwk.crv }, spec)

    const kid = options.kid ?? jwk.kid
    // WebCrypto confere `alg`/`use`/`key_ops`/`ext` com os parâmetros pedidos: só os membros da chave passam.
    const publicJwk = JWTKey.pick(jwk, PUBLIC_MEMBERS)
    try {
      if (spec.family === 'HMAC') {
        // O tamanho mínimo é conferido em `checked()` pelo `length` da chave importada.
        const key = await crypto.subtle.importKey('jwk', JWTKey.pick(jwk, ['kty', 'k']), spec.importParams, false, ['sign', 'verify'])
        return JWTKey.checked(spec, kid, key, key)
      }
      const verify = await crypto.subtle.importKey('jwk', publicJwk, spec.importParams, false, ['verify'])
      if (jwk.d === undefined) return JWTKey.checked(spec, kid, undefined, verify)
      const privateJwk = JWTKey.pick(jwk, [...PUBLIC_MEMBERS, ...PRIVATE_MEMBERS])
      const sign = await crypto.subtle.importKey('jwk', privateJwk, spec.importParams, false, ['sign'])
      return JWTKey.checked(spec, kid, sign, verify)
    } catch (cause) {
      throw JWTKey.wrap(cause)
    }
  }

  /**
   * `CryptoKey` já importada; uma privada extraível ganha a pública derivada.
   * Os `usages` são conferidos aqui: sem eles o WebCrypto lançaria a cada
   * requisição e o erro viraria um `SIGNATURE_INVALID` enganoso.
   */
  static async fromCryptoKey(key: CryptoKey, alg: JWTAlgorithmName, options: JWTKeyOptions = {}): Promise<JWTKey> {
    const spec = JWTAlgorithm.get(alg)
    const needed = JWTKey.USAGES[key.type]
    if (!needed.every((usage) => key.usages.includes(usage))) {
      throw new JWTError(`A ${key.type} CryptoKey needs the usages: ${needed.join(', ')}`, C.KEY_INVALID)
    }
    const algorithm = key.algorithm as Partial<RsaHashedKeyAlgorithm & EcKeyAlgorithm>
    const expected = spec.importParams as Partial<RsaHashedImportParams & EcKeyImportParams> & { name: string }
    if (
      algorithm.name !== expected.name ||
      (spec.hash !== undefined && spec.family !== 'ECDSA' && algorithm.hash?.name !== spec.hash) ||
      (spec.family === 'ECDSA' && algorithm.namedCurve !== spec.curve)
    ) {
      throw new JWTError(`The CryptoKey (${algorithm.name}) cannot be used with ${alg}`, C.KEY_ALG_MISMATCH)
    }

    if (key.type === 'secret') return JWTKey.checked(spec, options.kid, key, key)
    if (key.type === 'public') return JWTKey.checked(spec, options.kid, undefined, key)
    let verify: CryptoKey | undefined
    if (key.extractable) {
      const publicJwk = JWTKey.pick(await crypto.subtle.exportKey('jwk', key), PUBLIC_MEMBERS)
      verify = await crypto.subtle.importKey('jwk', publicJwk, spec.importParams, false, ['verify'])
    }
    return JWTKey.checked(spec, options.kid, key, verify)
  }

  /** Despacho por tipo de entrada: `CryptoKey`, bytes (segredo), string (PEM ou segredo) ou JWK. */
  static import(input: JWTKeyInput, alg: JWTAlgorithmName, options: JWTKeyOptions = {}): Promise<JWTKey> {
    if (input instanceof CryptoKey) return JWTKey.fromCryptoKey(input, alg, options)
    if (input instanceof Uint8Array) return JWTKey.fromSecret(input, alg, options)
    if (typeof input === 'string') {
      return input.trimStart().startsWith('-----BEGIN') ? JWTKey.fromPEM(input, alg, options) : JWTKey.fromSecret(input, alg, options)
    }
    return JWTKey.fromJWK(input, alg, options)
  }

  /** Versão só de verificação (sem a chave de assinatura). */
  toPublic(): JWTKey {
    if (!this.verifyingKey) throw new JWTError('This key has no public counterpart', C.KEY_INVALID)
    return new JWTKey(this.#spec, this.kid, undefined, this.verifyingKey)
  }

  /** `true` quando o `alg` do token é o desta chave (ou o alias EdDSA/Ed25519). */
  supports(alg: unknown): boolean {
    return typeof alg === 'string' && JWTAlgorithm.compatible(this.alg, alg)
  }

  async sign(data: Uint8Array): Promise<Uint8Array> {
    if (!this.signingKey) throw new JWTError('This key cannot sign', C.SIGNING_KEY_MISSING)
    const signature = await crypto.subtle.sign(this.#spec.signParams, this.signingKey, data)
    return new Uint8Array(signature)
  }

  /** Verificação em tempo constante (WebCrypto); assinatura de tamanho errado ou inválida devolve `false`. */
  async verify(data: Uint8Array, signature: Uint8Array): Promise<boolean> {
    if (!this.verifyingKey) throw new JWTError('This key cannot verify', C.KEY_INVALID)
    const spec = this.#spec
    if (spec.signatureLength !== undefined && signature.byteLength !== spec.signatureLength) return false
    try {
      return await crypto.subtle.verify(spec.signParams, this.verifyingKey, signature, data)
    } catch {
      return false
    }
  }

  /** Tipo de chave pelo OID do AlgorithmIdentifier (primeiros bytes do DER). */
  private static detect(der: Uint8Array): KeyKind {
    const head = der.subarray(0, 48)
    for (const [oid, kind] of OIDS) {
      if (JWTKey.indexOf(head, oid) !== -1) return kind
    }
    return { kty: 'unknown' }
  }

  private static indexOf(haystack: Uint8Array, needle: number[]): number {
    outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
      for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer
      return i
    }
    return -1
  }

  private static assertKind(kind: KeyKind, spec: AlgorithmSpec): void {
    if (kind.kty === 'unknown') throw new JWTError('Unsupported or unrecognised key type', C.KEY_INVALID)
    if (kind.kty !== spec.kty || (spec.curve !== undefined && kind.curve !== spec.curve)) {
      throw new JWTError(`A ${kind.curve ?? kind.kty} key cannot be used with ${spec.name}`, C.KEY_ALG_MISMATCH)
    }
  }

  /** Entropia mínima (RFC 8725 §3.5): HMAC >= hash e RSA >= 2048 bits. */
  private static checked(spec: AlgorithmSpec, kid: string | undefined, sign: CryptoKey | undefined, verify: CryptoKey | undefined): JWTKey {
    const algorithm = (sign ?? verify)!.algorithm as Partial<HmacKeyAlgorithm & RsaHashedKeyAlgorithm>
    if (spec.minKeyBytes !== undefined && algorithm.length! < spec.minKeyBytes * 8) {
      throw new JWTError(`${spec.name} needs a key of at least ${spec.minKeyBytes} bytes`, C.KEY_TOO_SHORT)
    }
    if (spec.minModulusBits !== undefined && algorithm.modulusLength! < spec.minModulusBits) {
      throw new JWTError(`${spec.name} needs an RSA key of at least ${spec.minModulusBits} bits`, C.KEY_TOO_SHORT)
    }
    return new JWTKey(spec, kid, sign, verify)
  }

  private static pick(jwk: JsonWebKey, members: readonly string[]): JsonWebKey {
    const out: Record<string, unknown> = {}
    for (const member of members) {
      if (Object.hasOwn(jwk, member)) out[member] = (jwk as Record<string, unknown>)[member]
    }
    return out as JsonWebKey
  }

  private static wrap(cause: unknown): JWTError {
    return cause instanceof JWTError ? cause : new JWTError('Invalid key material', C.KEY_INVALID, { cause })
  }
}
