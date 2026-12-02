/**
 * One stored value of a `PluginState` (boxed so a stored `undefined` is told
 * apart from an absent key).
 *
 * @typeParam V - Value type.
 */
export interface PluginStateEntry<V> {
  /** The stored value. */
  readonly value: V
}

/**
 * Backing storage of a `PluginState<S>`: one optional entry per schema key, so
 * `store[key]` is typed `PluginStateEntry<S[K]> | undefined` for every key `K`.
 *
 * @typeParam S - State schema.
 */
export type PluginStateStore<S extends object> = { [K in keyof S]?: PluginStateEntry<S[K]> }
