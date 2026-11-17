import type { MemoryStoreOptions, RateLimitStore } from '../types/rateLimit'

interface Entry {
  count: number
  expiresAt: number
}

/**
 * Store em memória (um processo). Não cria timers: chaves expiradas são
 * ignoradas na leitura e removidas por uma varredura **incremental** feita
 * durante as chamadas (no máximo `sweepBatchSize` entradas por chamada, uma
 * passada completa a cada `sweepIntervalMs`), então nenhuma requisição paga um
 * O(n) inteiro. `maxKeys` limita a memória: cheio, uma chave **expirada**
 * entre as `EVICTION_SCAN` mais antigas é descartada; sem nenhuma, a mais antiga
 * (ainda viva) sai, e aquele cliente recomeça do zero (a cota falha aberta).
 * Dimensione `maxKeys` acima dos clientes ativos por janela.
 */
export class MemoryStore implements RateLimitStore {
  /** Quantas entradas (das mais antigas) são examinadas atrás de uma expirada antes de despejar uma viva. */
  static readonly EVICTION_SCAN = 16

  readonly maxKeys: number
  readonly #entries = new Map<string, Entry>()
  readonly #clock: () => number
  readonly #sweepIntervalMs: number
  readonly #sweepBatchSize: number
  #nextSweep: number
  /** Iterador da varredura em andamento (o `Map` tolera remoções durante a iteração). */
  #cursor: IterableIterator<[string, Entry]> | undefined
  readonly #onLiveEviction: ((key: string) => void) | undefined
  /** Aviso padrão de despejo de chave viva já emitido (uma vez por store). */
  #warnedLiveEviction = false

  constructor(options: MemoryStoreOptions = {}) {
    const { clock = Date.now, sweepIntervalMs = 60_000, sweepBatchSize = 1_000, maxKeys = 100_000, onLiveEviction } = options
    if (typeof clock !== 'function') throw new TypeError('rate-limit: MemoryStore "clock" must be a function')
    if (typeof sweepIntervalMs !== 'number' || !Number.isFinite(sweepIntervalMs) || sweepIntervalMs < 0) {
      throw new TypeError(`rate-limit: MemoryStore "sweepIntervalMs" must be a finite number >= 0 (received ${String(sweepIntervalMs)})`)
    }
    if (!Number.isInteger(sweepBatchSize) || sweepBatchSize < 1) {
      throw new TypeError(`rate-limit: MemoryStore "sweepBatchSize" must be an integer >= 1 (received ${String(sweepBatchSize)})`)
    }
    if (!Number.isInteger(maxKeys) || maxKeys < 1) {
      throw new TypeError(`rate-limit: MemoryStore "maxKeys" must be an integer >= 1 (received ${String(maxKeys)})`)
    }
    if (onLiveEviction !== undefined && typeof onLiveEviction !== 'function') {
      throw new TypeError('rate-limit: MemoryStore "onLiveEviction" must be a function')
    }
    this.#onLiveEviction = onLiveEviction
    this.#clock = clock
    this.#sweepIntervalMs = sweepIntervalMs
    this.#sweepBatchSize = sweepBatchSize
    this.maxKeys = maxKeys
    this.#nextSweep = clock() + sweepIntervalMs
  }

  /** Chaves guardadas (inclui expiradas ainda não varridas). */
  get size(): number {
    return this.#entries.size
  }

  increment(key: string, ttlMs: number): number {
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new TypeError(`rate-limit: MemoryStore ttl must be a finite number of milliseconds > 0 (received ${String(ttlMs)})`)
    }
    const now = this.#now()
    const entry = this.#entries.get(key)
    if (entry && entry.expiresAt > now) return ++entry.count

    // Expirada: reinsere no fim, para a ordem do `Map` seguir a idade real.
    if (entry) this.#entries.delete(key)
    else if (this.#entries.size >= this.maxKeys) this.#evict(now)
    this.#entries.set(key, { count: 1, expiresAt: now + ttlMs })
    return 1
  }

  get(key: string): number | undefined {
    const now = this.#now()
    const entry = this.#entries.get(key)
    return entry && entry.expiresAt > now ? entry.count : undefined
  }

  reset(key: string): void {
    this.#entries.delete(key)
  }

  clear(): void {
    this.#entries.clear()
    this.#cursor = undefined
  }

  /**
   * Abre espaço: a primeira expirada entre as `EVICTION_SCAN` mais antigas (o
   * `Map` preserva a ordem de inserção; TTLs diferem entre políticas), senão a
   * mais antiga de todas.
   */
  #evict(now: number): void {
    let oldest: string | undefined
    let examined = 0
    for (const [key, entry] of this.#entries) {
      oldest ??= key
      if (entry.expiresAt <= now) {
        this.#entries.delete(key)
        return
      }
      if (++examined >= MemoryStore.EVICTION_SCAN) break
    }
    this.#entries.delete(oldest as string)
    this.#reportLiveEviction(oldest as string)
  }

  /**
   * Uma chave viva saiu: aquele cliente perdeu a contagem (rotação de chaves,
   * p. ex. IPv6 dentro de um /64, pode forçar isso). Chama `onLiveEviction` a
   * cada despejo; sem ele, emite um `process.emitWarning` uma única vez.
   */
  #reportLiveEviction(key: string): void {
    if (this.#onLiveEviction) {
      this.#onLiveEviction(key)
      return
    }
    if (this.#warnedLiveEviction) return
    this.#warnedLiveEviction = true
    process.emitWarning(
      `rate-limit: MemoryStore reached maxKeys (${this.maxKeys}) with no expired key to drop; a live counter was evicted and that client's quota restarted. Increase maxKeys, keep ipv6Subnet enabled (default 56, or 64) instead of false, or use an external store.`,
      { code: 'ASTERFLOW_RATE_LIMIT_LIVE_EVICTION' }
    )
  }

  /** Relógio atual; avança a varredura em até `sweepBatchSize` entradas quando o intervalo venceu. */
  #now(): number {
    const now = this.#clock()
    if (now < this.#nextSweep) return now

    this.#cursor ??= this.#entries.entries()
    for (let examined = 0; examined < this.#sweepBatchSize; examined++) {
      const next = this.#cursor.next()
      if (next.done) {
        // Passada completa: a próxima começa só depois do intervalo.
        this.#cursor = undefined
        this.#nextSweep = now + this.#sweepIntervalMs
        return now
      }
      const [key, entry] = next.value
      if (entry.expiresAt <= now) this.#entries.delete(key)
    }
    return now
  }
}
