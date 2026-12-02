import type { JsonWebKey } from '../types/webcrypto'
import type { JWTAlgorithmName, JWTHeaderParameters } from '../types/jwt'
import { JWTAlgorithm } from './JWTAlgorithm'
import { JWTError } from './JWTError'
import { JWTKey } from './JWTKey'
import type { JWKEntry, RemoteJWKSetOptions } from '../types/jwks'
import { JWTErrorCodes } from './JWTErrorCodes'

const C = JWTErrorCodes

/** Private members (RFC 7518 §6): a published JWKS can never carry them. */
const PRIVATE_MEMBERS = ['d', 'k', 'p', 'q', 'dp', 'dq', 'qi', 'oth'] as const

/** Set of public keys (RFC 7517) resolved by the token header. */
export abstract class JWKSet {
  /** Maximum number of keys tried for a token without `kid` (avoids scanning the whole set). */
  static readonly MAX_CANDIDATES = 5

  /** Keys imported per JWK and `alg` (the JWK object is the cache key). */
  readonly #imported = new WeakMap<object, Map<string, Promise<JWTKey>>>()

  /** Candidates for the token: the `kid` one, or up to `MAX_CANDIDATES` compatible ones when there is no `kid`. */
  abstract getKeys(header: JWTHeaderParameters): Promise<readonly JWTKey[]>

  /**
   * Identity of the current set of keys; it changes whenever the set does. `verify.cache`
   * only serves a token while the revision that verified it is current, so a subclass
   * that does not override it (`undefined`) is never cached.
   */
  get revision(): object | undefined {
    return undefined
  }

  /** A single key; more than one candidate throws `JWKS_MULTIPLE_KEYS`. */
  async getKey(header: JWTHeaderParameters): Promise<JWTKey> {
    const keys = await this.getKeys(header)
    if (keys.length > 1) throw new JWTError('Multiple matching keys in the JWKS', C.JWKS_MULTIPLE_KEYS)
    return keys[0]!
  }

  /**
   * jose-style selection: only PUBLIC signing keys compatible with the
   * `alg` (kty/crv/`alg`/`use`/`key_ops`); by `kid` when the token carries one.
   * `oct` and any private member are refused: an HMAC secret in a published
   * JWKS would let anyone forge tokens (RFC 8725 §3.1/§3.5).
   * The main guard is `JWT.#verifySignature`, which never queries the JWKS for
   * the HMAC family; the `oct` filter here is only defense in depth.
   * A bad key is ignored, it never brings the set down.
   */
  protected async resolve(keys: readonly unknown[], header: JWTHeaderParameters): Promise<readonly JWTKey[]> {
    const spec = JWTAlgorithm.get(header.alg)
    const kid = typeof header.kid === 'string' ? header.kid : undefined
    const matches = keys.filter((entry): entry is JWKEntry => {
      if (typeof entry !== 'object' || entry === null) return false
      const jwk = entry as JWKEntry
      return jwk.kty !== 'oct' &&
        jwk.kty === spec.kty &&
        !PRIVATE_MEMBERS.some((member) => Object.hasOwn(jwk, member)) &&
        (spec.curve === undefined || jwk.crv === spec.curve) &&
        (jwk.use === undefined || jwk.use === 'sig') &&
        (!Array.isArray(jwk.key_ops) || jwk.key_ops.includes('verify')) &&
        (jwk.alg === undefined || JWTAlgorithm.compatible(jwk.alg, spec.name)) &&
        (kid === undefined || jwk.kid === kid)
    })

    if (matches.length === 0) throw new JWTError('No matching key in the JWKS', C.KEY_NOT_FOUND)
    if (matches.length > JWKSet.MAX_CANDIDATES) throw new JWTError('Too many matching keys in the JWKS', C.JWKS_MULTIPLE_KEYS)

    const settled = await Promise.allSettled(matches.map((jwk) => this.import(jwk, spec.name)))
    const imported = settled.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
    if (imported.length === 0) {
      throw new JWTError('No usable key in the JWKS', C.KEY_NOT_FOUND, { cause: (settled[0] as PromiseRejectedResult).reason })
    }
    return imported
  }

  private import(jwk: JWKEntry, alg: JWTAlgorithmName): Promise<JWTKey> {
    let byAlg = this.#imported.get(jwk)
    if (!byAlg) this.#imported.set(jwk, byAlg = new Map())
    let key = byAlg.get(alg)
    if (!key) byAlg.set(alg, key = JWTKey.fromJWK(jwk, alg))
    return key
  }

  /** Valid `{ keys: [...] }`. */
  protected static isSet(value: unknown): value is { keys: unknown[] } {
    return typeof value === 'object' && value !== null && Array.isArray((value as { keys?: unknown }).keys)
  }
}

/** In-memory JWKS. */
export class LocalJWKSet extends JWKSet {
  readonly #keys: readonly unknown[]

  constructor(jwks: { keys: JsonWebKey[] }) {
    super()
    if (!JWKSet.isSet(jwks)) throw new JWTError('A JWK Set must be an object with a "keys" array', C.KEY_INVALID)
    this.#keys = [...jwks.keys]
  }

  override get revision(): object {
    return this.#keys
  }

  getKeys(header: JWTHeaderParameters): Promise<readonly JWTKey[]> {
    return this.resolve(this.#keys, header)
  }
}

/**
 * Remote JWKS with a cache (`cacheMaxAge`), one shared in-flight fetch,
 * `cooldown` for an unknown `kid` and for failed fetches, `timeout`,
 * size limits (`maxBytes`/`maxKeys`) and refused redirects. An
 * update that fails keeps the previous cache for up to `maxStale`. The token
 * `jku`/`x5u` headers are never followed.
 */
export class RemoteJWKSet extends JWKSet {
  readonly url: URL
  readonly #fetch: typeof fetch
  readonly #cacheMaxAge: number
  readonly #cooldown: number
  readonly #maxStale: number
  readonly #timeout: number
  readonly #maxBytes: number
  readonly #maxKeys: number
  readonly #headers: Record<string, string>
  readonly #now: () => number
  #keys: readonly unknown[] | undefined
  #fetchedAt = -Infinity
  #attemptedAt = -Infinity
  #failure: JWTError | undefined
  #pending: Promise<void> | undefined

  constructor(url: string | URL, options: RemoteJWKSetOptions = {}) {
    super()
    this.url = new URL(url)
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#cacheMaxAge = options.cacheMaxAge ?? 600_000
    this.#cooldown = options.cooldown ?? 30_000
    this.#maxStale = options.maxStale ?? 86_400_000
    this.#timeout = options.timeout ?? 5_000
    this.#maxBytes = options.maxBytes ?? 524_288
    this.#maxKeys = options.maxKeys ?? 100
    this.#headers = options.headers ?? {}
    this.#now = options.now ?? Date.now
  }

  /** Cache present and within `cacheMaxAge`. */
  get fresh(): boolean {
    return this.#keys !== undefined && this.#now() - this.#fetchedAt < this.#cacheMaxAge
  }

  /** Last downloaded set while it is fresh; `undefined` forces a new check once it has to be refreshed. */
  override get revision(): object | undefined {
    return this.fresh ? this.#keys : undefined
  }

  async getKeys(header: JWTHeaderParameters): Promise<readonly JWTKey[]> {
    if (!this.fresh) await this.refresh()

    try {
      return await this.resolve(this.#keys!, header)
    } catch (error) {
      // An unknown `kid` may be a rotation: fetch again, at most once per `cooldown`.
      if (!(error instanceof JWTError) || error.code !== C.KEY_NOT_FOUND || this.#now() - this.#attemptedAt < this.#cooldown) throw error
      await this.reload()
      return this.resolve(this.#keys!, header)
    }
  }

  /** Fetches the JWKS now (simultaneous calls share the same fetch), ignoring the `cooldown`. */
  reload(): Promise<void> {
    this.#pending ??= this.load().finally(() => {
      this.#pending = undefined
    })
    return this.#pending
  }

  /**
   * Refreshes an expired cache. A recent failure (within the `cooldown`) does not
   * trigger another fetch: during an IdP outage each request does not become a
   * `fetch`. Without a cache, or with one that is too old (`cacheMaxAge + maxStale`), the
   * failure is propagated.
   */
  private async refresh(): Promise<void> {
    if (this.#failure === undefined || this.#now() - this.#attemptedAt >= this.#cooldown) {
      try {
        await this.reload()
        return
      } catch {
        // Handled below with `#failure`.
      }
    }
    if (this.#keys === undefined || this.#now() - this.#fetchedAt > this.#cacheMaxAge + this.#maxStale) throw this.#failure
  }

  private async load(): Promise<void> {
    this.#attemptedAt = this.#now()
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new JWTError('JWKS request timed out', C.JWKS_UNAVAILABLE))
      }, this.#timeout)
    })

    try {
      this.#keys = await Promise.race([this.download(controller.signal), timeout])
      this.#fetchedAt = this.#now()
      this.#failure = undefined
    } catch (error) {
      throw this.#failure = error instanceof JWTError ? error : new JWTError('JWKS request failed', C.JWKS_UNAVAILABLE, { cause: error })
    } finally {
      clearTimeout(timer)
    }
  }

  private async download(signal: AbortSignal): Promise<readonly unknown[]> {
    const response = await this.#fetch(this.url, {
      headers: { accept: 'application/json', ...this.#headers },
      signal,
      redirect: 'error'
    })
    if (!response.ok) {
      // Releases the keep-alive socket instead of waiting for the GC.
      void response.body?.cancel().catch(() => {})
      throw new JWTError(`JWKS request failed with status ${response.status}`, C.JWKS_UNAVAILABLE)
    }
    const declared = Number(response.headers.get('content-length'))
    if (declared > this.#maxBytes) {
      void response.body?.cancel().catch(() => {})
      throw new JWTError('The JWKS response is too large', C.JWKS_UNAVAILABLE)
    }
    const text = await this.readBody(response)
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch (cause) {
      throw new JWTError('The JWKS response is not valid JSON', C.JWKS_UNAVAILABLE, { cause })
    }
    if (!JWKSet.isSet(body)) throw new JWTError('The JWKS response has no "keys" array', C.JWKS_UNAVAILABLE)
    if (body.keys.length > this.#maxKeys) throw new JWTError('The JWKS response has too many keys', C.JWKS_UNAVAILABLE)
    return body.keys
  }

  /** Reads the body in pieces and stops at `maxBytes`, without buffering a huge response. */
  private async readBody(response: Response): Promise<string> {
    const reader = response.body?.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > this.#maxBytes) {
        void reader.cancel().catch(() => {})
        throw new JWTError('The JWKS response is too large', C.JWKS_UNAVAILABLE)
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks).toString('utf8')
  }
}
