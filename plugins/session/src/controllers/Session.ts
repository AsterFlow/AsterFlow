import type { RegenerateOptions, SessionData } from '../types/session'
import { SessionError } from './SessionError'

/** Estado inicial de uma `Session` (montado pelo `SessionManager`). */
export interface SessionInit<D extends object> {
  id: string
  data: Partial<D>
  createdAt: number
  expiresAt: number
  /** `true`: o ID não veio do store (sessão nova). */
  isNew: boolean
  generateId: () => string
  /** @internal Recebe cada ID que deixou de valer (regenerate/destroy); o manager o remove do store no `onSend`. */
  onStale?: (id: string) => void
}

/** Chaves que nunca entram nos dados (prototype pollution via JSON/`assign`). */
const UNSAFE_KEYS: ReadonlySet<PropertyKey> = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * A sessão de uma requisição (`await request.session()`).
 *
 * Mutações rasas (`set`/`delete`/`assign`) marcam a sessão como modificada;
 * mutações aninhadas (`session.get('cart').push(x)`) não são detectadas: chame
 * `markModified()`. Mudanças no store (`regenerate`/`destroy`/salvar) só
 * acontecem no fim da requisição (`onSend`). O ID nunca aparece em `toJSON()`.
 */
export class Session<D extends object = SessionData> {
  #id: string
  #data: Partial<D>
  #createdAt: number
  readonly #expiresAt: number
  #isNew: boolean
  #modified = false
  #destroyed = false
  #touched = false
  readonly #generateId: () => string
  readonly #onStale: (id: string) => void

  constructor(init: SessionInit<D>) {
    this.#id = init.id
    this.#data = Session.#sanitize(init.data)
    this.#createdAt = init.createdAt
    this.#expiresAt = init.expiresAt
    this.#isNew = init.isNew
    this.#generateId = init.generateId
    this.#onStale = init.onStale ?? (() => {})
  }

  get id(): string {
    return this.#id
  }

  get isNew(): boolean {
    return this.#isNew
  }

  get isModified(): boolean {
    return this.#modified
  }

  get isDestroyed(): boolean {
    return this.#destroyed
  }

  /** `touch()` foi chamado (renova cookie e TTL nesta resposta). */
  get isTouched(): boolean {
    return this.#touched
  }

  get createdAt(): number {
    return this.#createdAt
  }

  /** Prazo do registro como foi carregado (o novo prazo só existe depois do `onSend`). */
  get expiresAt(): number {
    return this.#expiresAt
  }

  /** Cópia rasa congelada dos dados (use `set`/`assign` para alterar). */
  get data(): Readonly<Partial<D>> {
    return Object.freeze({ ...this.#data })
  }

  get<K extends keyof D>(key: K): D[K] | undefined {
    return this.#data[key]
  }

  has(key: keyof D): boolean {
    return Object.hasOwn(this.#data, key)
  }

  set<K extends keyof D>(key: K, value: D[K]): this {
    this.#writable()
    if (UNSAFE_KEYS.has(key)) return this
    this.#data[key] = value
    this.#modified = true
    return this
  }

  delete(key: keyof D): boolean {
    this.#writable()
    if (!this.has(key)) return false
    delete this.#data[key]
    this.#modified = true
    return true
  }

  /** Copia as chaves próprias de `partial` (ignora `__proto__`/`constructor`/`prototype`). */
  assign(partial: Partial<D>): this {
    this.#writable()
    Session.#copy(this.#data, partial)
    this.#modified = true
    return this
  }

  /** Força o salvamento (após mutar um valor aninhado). */
  markModified(): this {
    this.#writable()
    this.#modified = true
    return this
  }

  /** Renova cookie e TTL nesta resposta, mesmo sem `rolling`. */
  touch(): this {
    this.#writable()
    this.#touched = true
    return this
  }

  /**
   * Troca o ID (proteção contra session fixation; chame no login/troca de
   * privilégio). Síncrono: o ID antigo sai do store e o novo é gravado no fim
   * da requisição. O prazo absoluto continua o mesmo, salvo `resetAbsolute`.
   * `{ keep: false }` também limpa os dados.
   * Atenção: se a resposta terminar em 5xx (sem `saveOnError`), o ID antigo já
   * foi removido e o novo não é gravado — a sessão termina (fail-safe, OWASP).
   */
  regenerate(options: RegenerateOptions = {}): this {
    this.#writable()
    if (!this.#isNew) this.#onStale(this.#id)
    this.#id = this.#generateId()
    this.#isNew = true
    if (options.resetAbsolute === true) this.#createdAt = Date.now()
    if (options.keep === false) this.#data = Session.#sanitize({})
    this.#modified = true
    return this
  }

  /** Invalida a sessão (logout): o store e o cookie são limpos no fim da requisição. */
  destroy(): void {
    if (this.#destroyed) return
    if (!this.#isNew) this.#onStale(this.#id)
    this.#destroyed = true
    this.#data = Session.#sanitize({})
  }

  toJSON(): Partial<D> {
    return { ...this.#data }
  }

  #writable(): void {
    if (this.#destroyed) throw new SessionError('Session was destroyed', 'DESTROYED')
  }

  /** Objeto sem prototype com as chaves seguras de `source`. */
  static #sanitize<T extends object>(source: T): T {
    return Session.#copy(Object.create(null) as T, source)
  }

  static #copy<T extends object>(target: T, source: Partial<T>): T {
    for (const key of Object.keys(source)) {
      if (!UNSAFE_KEYS.has(key)) (target as Record<string, unknown>)[key] = (source as Record<string, unknown>)[key]
    }
    return target
  }
}
