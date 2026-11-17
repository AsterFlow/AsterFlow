import type { JsonWebKey } from '../types/webcrypto'
import { JWTErrorCodes, type JWTAlgorithmName, type JWTHeaderParameters } from '../types/jwt'
import { JWTAlgorithm } from './JWTAlgorithm'
import { JWTError } from './JWTError'
import { JWTKey } from './JWTKey'

const C = JWTErrorCodes

type JWKEntry = JsonWebKey & { kid?: string, use?: string }

/** Membros privados (RFC 7518 §6): um JWKS publicado nunca pode trazê-los. */
const PRIVATE_MEMBERS = ['d', 'k', 'p', 'q', 'dp', 'dq', 'qi', 'oth'] as const

export interface RemoteJWKSetOptions {
  /** `fetch` injetável (testes, proxies). */
  fetch?: typeof fetch
  /** Validade do cache em ms (padrão 600 000 = 10 min). */
  cacheMaxAge?: number
  /** Intervalo mínimo entre buscas (`kid` desconhecido ou busca que falhou) em ms (padrão 30 000). */
  cooldown?: number
  /**
   * Por quanto tempo, além de `cacheMaxAge`, as chaves antigas continuam valendo
   * enquanto as atualizações falham, em ms (padrão 86 400 000 = 24 h). Depois
   * disso a falha é propagada: uma chave removida pelo IdP não fica confiável
   * para sempre só porque o endpoint ficou inacessível.
   */
  maxStale?: number
  /** Timeout da busca (inclui o corpo) em ms (padrão 5 000). */
  timeout?: number
  /** Tamanho máximo do corpo em bytes (padrão 524 288 = 512 KiB). */
  maxBytes?: number
  /** Número máximo de chaves no conjunto (padrão 100). */
  maxKeys?: number
  /** Headers extras da requisição. */
  headers?: Record<string, string>
  /** Relógio injetável em ms (testes). */
  now?: () => number
}

/** Conjunto de chaves públicas (RFC 7517) resolvidas pelo cabeçalho do token. */
export abstract class JWKSet {
  /** Máximo de chaves tentadas para um token sem `kid` (evita varrer o conjunto inteiro). */
  static readonly MAX_CANDIDATES = 5

  /** Chaves importadas por JWK e `alg` (o objeto do JWK é a chave do cache). */
  readonly #imported = new WeakMap<object, Map<string, Promise<JWTKey>>>()

  /** Candidatas para o token: a do `kid`, ou até `MAX_CANDIDATES` compatíveis quando não há `kid`. */
  abstract getKeys(header: JWTHeaderParameters): Promise<readonly JWTKey[]>

  /** Uma única chave; mais de uma candidata lança `JWKS_MULTIPLE_KEYS`. */
  async getKey(header: JWTHeaderParameters): Promise<JWTKey> {
    const keys = await this.getKeys(header)
    if (keys.length > 1) throw new JWTError('Multiple matching keys in the JWKS', C.JWKS_MULTIPLE_KEYS)
    return keys[0]!
  }

  /**
   * Seleção estilo jose: só chaves de assinatura PÚBLICAS compatíveis com o
   * `alg` (kty/crv/`alg`/`use`/`key_ops`); por `kid` quando o token traz um.
   * `oct` e qualquer membro privado são recusados: um segredo HMAC num JWKS
   * publicado deixaria qualquer um forjar tokens (RFC 8725 §3.1/§3.5).
   * A guarda principal é `JWT.#verifySignature`, que nunca consulta o JWKS para
   * a família HMAC; o filtro de `oct` aqui é só defesa em profundidade.
   * Uma chave ruim é ignorada, nunca derruba o conjunto.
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

  /** `{ keys: [...] }` válido. */
  protected static isSet(value: unknown): value is { keys: unknown[] } {
    return typeof value === 'object' && value !== null && Array.isArray((value as { keys?: unknown }).keys)
  }
}

/** JWKS em memória. */
export class LocalJWKSet extends JWKSet {
  readonly #keys: readonly unknown[]

  constructor(jwks: { keys: JsonWebKey[] }) {
    super()
    if (!JWKSet.isSet(jwks)) throw new JWTError('A JWK Set must be an object with a "keys" array', C.KEY_INVALID)
    this.#keys = [...jwks.keys]
  }

  getKeys(header: JWTHeaderParameters): Promise<readonly JWTKey[]> {
    return this.resolve(this.#keys, header)
  }
}

/**
 * JWKS remoto com cache (`cacheMaxAge`), uma busca em voo compartilhada,
 * `cooldown` para `kid` desconhecido e para buscas que falharam, `timeout`,
 * limites de tamanho (`maxBytes`/`maxKeys`) e redirecionamentos recusados. Uma
 * atualização que falha mantém o cache anterior por até `maxStale`. Os headers
 * `jku`/`x5u` do token nunca são seguidos.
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

  /** Cache presente e dentro de `cacheMaxAge`. */
  get fresh(): boolean {
    return this.#keys !== undefined && this.#now() - this.#fetchedAt < this.#cacheMaxAge
  }

  async getKeys(header: JWTHeaderParameters): Promise<readonly JWTKey[]> {
    if (!this.fresh) await this.refresh()

    try {
      return await this.resolve(this.#keys!, header)
    } catch (error) {
      // `kid` desconhecido pode ser rotação: busca de novo, no máximo uma vez por `cooldown`.
      if (!(error instanceof JWTError) || error.code !== C.KEY_NOT_FOUND || this.#now() - this.#attemptedAt < this.#cooldown) throw error
      await this.reload()
      return this.resolve(this.#keys!, header)
    }
  }

  /** Busca o JWKS agora (chamadas simultâneas compartilham a mesma busca), ignorando o `cooldown`. */
  reload(): Promise<void> {
    this.#pending ??= this.load().finally(() => {
      this.#pending = undefined
    })
    return this.#pending
  }

  /**
   * Atualiza um cache vencido. Uma falha recente (dentro do `cooldown`) não
   * dispara outra busca: durante uma queda do IdP cada requisição não vira um
   * `fetch`. Sem cache, ou com ele velho demais (`cacheMaxAge + maxStale`), a
   * falha é propagada.
   */
  private async refresh(): Promise<void> {
    if (this.#failure === undefined || this.#now() - this.#attemptedAt >= this.#cooldown) {
      try {
        await this.reload()
        return
      } catch {
        // Tratado abaixo com `#failure`.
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
      // Libera o socket keep-alive em vez de esperar o GC.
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

  /** Lê o corpo em pedaços e para em `maxBytes`, sem bufferizar uma resposta gigante. */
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
