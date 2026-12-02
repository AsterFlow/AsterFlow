import type { RegenerateOptions, SessionData, SessionInit } from '../types/session'
import { SessionError } from './SessionError'

/** Keys that never enter the data (prototype pollution via JSON/`assign`). */
const UNSAFE_KEYS: ReadonlySet<PropertyKey> = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * The session of a request (`await request.session()`).
 *
 * Shallow mutations (`set`/`delete`/`assign`) mark the session as modified;
 * nested mutations (`session.get('cart').push(x)`) are not detected: call
 * `markModified()`. Store changes (`regenerate`/`destroy`/save) only
 * happen at the end of the request (`onSend`). The ID never shows up in `toJSON()`.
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
  readonly #saveUninitialized: boolean
  readonly #generateId: () => string
  readonly #onStale: (id: string) => void

  constructor(init: SessionInit<D>) {
    this.#id = init.id
    this.#data = Session.#sanitize(init.data)
    this.#createdAt = init.createdAt
    this.#expiresAt = init.expiresAt
    this.#isNew = init.isNew
    this.#saveUninitialized = init.saveUninitialized ?? false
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

  /**
   * `true` if the next request will find this session: it came from the store or has
   * something to save (in a response that is not a 5xx). Until then `id` is provisional.
   */
  get isPersistent(): boolean {
    return !this.#destroyed && (!this.#isNew || this.#modified || this.#saveUninitialized)
  }

  /** `touch()` was called (renews cookie and TTL on this response). */
  get isTouched(): boolean {
    return this.#touched
  }

  get createdAt(): number {
    return this.#createdAt
  }

  /** Idle deadline written with the record that was loaded (the new one only exists after `onSend`). */
  get expiresAt(): number {
    return this.#expiresAt
  }

  /** Frozen shallow copy of the data (use `set`/`assign` to change it). */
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

  /** Copies the own keys of `partial` (ignores `__proto__`/`constructor`/`prototype`). */
  assign(partial: Partial<D>): this {
    this.#writable()
    Session.#copy(this.#data, partial)
    this.#modified = true
    return this
  }

  /** Forces the save (after mutating a nested value). */
  markModified(): this {
    this.#writable()
    this.#modified = true
    return this
  }

  /** Renews cookie and TTL on this response, even without `rolling`. */
  touch(): this {
    this.#writable()
    this.#touched = true
    return this
  }

  /**
   * Replaces the ID (protection against session fixation; call it on login/privilege
   * change). Synchronous: the old ID leaves the store and the new one is written at the end
   * of the request. The absolute deadline stays the same, unless `resetAbsolute`.
   * `{ keep: false }` also clears the data.
   * Other requests still running with the old ID can no longer save it.
   * Note: if the response ends in a 5xx (without `saveOnError`), the old ID was already
   * removed and the new one is not written — the session ends (fail-safe, OWASP).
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

  /** Invalidates the session (logout): the store and the cookie are cleared at the end of the request. */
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

  /** Prototype-less object with the safe keys of `source`. */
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
