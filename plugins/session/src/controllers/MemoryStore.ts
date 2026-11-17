import { SessionError } from './SessionError'
import type { SessionData, SessionRecord, SessionStore } from '../types/session'

export interface MemoryStoreOptions {
  /**
   * Máximo de sessões. Ao exceder, os expirados saem primeiro e depois a menos
   * recentemente gravada/tocada (LRU). Padrão 10_000. Cuidado: rotas que gravam
   * sessão sem autenticação (ou `saveUninitialized: true`) deixam um cliente sem
   * cookie despejar sessões reais; dimensione o limite ou use um store externo.
   */
  maxEntries?: number
  /** Intervalo (ms) da varredura de expirados. Padrão 60_000; `0` desativa. */
  cleanupInterval?: number
}

interface Entry<D extends object> {
  record: SessionRecord<D>
  until: number
}

/**
 * Store em memória limitado (TTL + `maxEntries`, LRU). Um processo só: para
 * vários processos/instâncias use um store compartilhado (Redis etc.).
 * Os valores são copiados com `structuredClone` na entrada e na saída.
 */
export class MemoryStore<D extends object = SessionData> implements SessionStore<D> {
  readonly maxEntries: number
  readonly #entries = new Map<string, Entry<D>>()
  readonly #timer: ReturnType<typeof setInterval> | undefined

  constructor({ maxEntries = 10_000, cleanupInterval = 60_000 }: MemoryStoreOptions = {}) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) {
      throw new SessionError(`Invalid maxEntries: ${String(maxEntries)} (positive integer)`, 'INVALID_OPTION')
    }
    if (!Number.isFinite(cleanupInterval) || cleanupInterval < 0) {
      throw new SessionError(`Invalid cleanupInterval: ${String(cleanupInterval)} (finite, >= 0)`, 'INVALID_OPTION')
    }
    this.maxEntries = maxEntries
    if (cleanupInterval > 0) {
      this.#timer = setInterval(() => this.sweep(), cleanupInterval)
      // Não segura o processo vivo.
      this.#timer.unref?.()
    }
  }

  get size(): number {
    return this.#entries.size
  }

  /** Timer da varredura (`undefined` se desativada). */
  get timer(): ReturnType<typeof setInterval> | undefined {
    return this.#timer
  }

  get(id: string): Promise<SessionRecord<D> | undefined> {
    const entry = this.#entries.get(id)
    if (!entry) return Promise.resolve(undefined)
    if (entry.until <= Date.now()) {
      this.#entries.delete(id)
      return Promise.resolve(undefined)
    }
    return Promise.resolve(structuredClone(entry.record))
  }

  set(id: string, record: SessionRecord<D>, ttl: number): Promise<void> {
    this.#put(id, structuredClone(record), ttl)
    return Promise.resolve()
  }

  touch(id: string, record: SessionRecord<D>, ttl: number): Promise<void> {
    const entry = this.#entries.get(id)
    if (entry) this.#put(id, { ...entry.record, expiresAt: record.expiresAt }, ttl)
    return Promise.resolve()
  }

  destroy(id: string): Promise<void> {
    this.#entries.delete(id)
    return Promise.resolve()
  }

  /** Remove as entradas expiradas; devolve quantas saíram. */
  sweep(): number {
    const now = Date.now()
    let removed = 0
    for (const [id, entry] of this.#entries) {
      if (entry.until <= now) {
        this.#entries.delete(id)
        removed++
      }
    }
    return removed
  }

  clear(): void {
    this.#entries.clear()
  }

  close(): void {
    clearInterval(this.#timer)
  }

  /** Reinsere no fim (mais recente); cheio, varre expirados e então despeja a mais antiga. */
  #put(id: string, record: SessionRecord<D>, ttl: number): void {
    this.#entries.delete(id)
    this.#entries.set(id, { record, until: Date.now() + ttl * 1000 })
    if (this.#entries.size > this.maxEntries) this.sweep()
    while (this.#entries.size > this.maxEntries) {
      this.#entries.delete(this.#entries.keys().next().value!)
    }
  }
}
