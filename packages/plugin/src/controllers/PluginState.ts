import type { PluginStateEntry, PluginStateStore } from '../types/pluginState'

/**
 * Per-app, per-plugin state shared by the hooks of one registration
 * (`beforeInitialize` -> `onRequest` -> `onClose`...). Every `app.use(plugin)`
 * creates its own `ResolvedPlugin` and therefore its own state: two apps (or two
 * registrations) never share values. Every hook reads it as `args.state`.
 *
 * Typing: declare the schema with `Plugin.create(...).state<{ hits: number }>()`;
 * hooks receive `PluginState<{ hits: number }>` and `get('hits')` is
 * `number | undefined`. Keys outside the schema do not compile.
 *
 * Storage is a `PluginStateStore<S>` keyed by the schema keys (each value boxed,
 * so a stored `undefined` is told apart from an absent key): every read and
 * write is checked against `S[K]` without casts.
 *
 * @typeParam S - State schema.
 */
export class PluginState<S extends object = Record<string, unknown>> {
  readonly #values: PluginStateStore<S>

  constructor() {
    this.#values = {}
  }

  /**
   * @param key - State key.
   * @returns The value stored in `key` (`undefined` when absent).
   */
  get<K extends keyof S & string>(key: K): S[K] | undefined {
    return this.#entry(key)?.value
  }

  /**
   * Stores `value` in `key`.
   *
   * @param key - State key.
   * @param value - Value to store.
   * @returns `value`, with its own (possibly narrower) type.
   */
  set<K extends keyof S & string, V extends S[K]>(key: K, value: V): V {
    const entry: PluginStateEntry<S[K]> = { value }
    // `defineProperty` (not `=`) so a key named `__proto__` is stored as an own property.
    Object.defineProperty(this.#values, key, { value: entry, writable: true, enumerable: true, configurable: true })
    return value
  }

  /**
   * Value of `key`, created with `init()` on the first call. The result is typed
   * `S[K]` (not the type `init()` returns): when the key already holds a value,
   * that value was stored by another call and is only known to be an `S[K]`.
   *
   * @param key - State key.
   * @param init - Creates the initial value.
   * @returns The stored value.
   */
  ensure<K extends keyof S & string>(key: K, init: () => S[K]): S[K] {
    const entry = this.#entry(key)
    return entry ? entry.value : this.set(key, init())
  }

  /**
   * @param key - State key.
   * @returns Whether `key` holds a value.
   */
  has(key: keyof S & string): boolean {
    return Object.hasOwn(this.#values, key)
  }

  /**
   * @param key - State key.
   * @returns The own entry of `key` (inherited properties are ignored).
   */
  #entry<K extends keyof S & string>(key: K): PluginStateEntry<S[K]> | undefined {
    return Object.hasOwn(this.#values, key) ? this.#values[key] : undefined
  }

  /**
   * @param key - State key.
   * @returns Whether a value was removed.
   */
  delete(key: keyof S & string): boolean {
    if (!this.has(key)) return false
    return Reflect.deleteProperty(this.#values, key)
  }
}
