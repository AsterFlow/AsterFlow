/**
 * Valor de `set`/`ensure`: com um schema declarado (`Plugin.state<S>()`) é o
 * tipo da chave; sem schema (`unknown`) é o tipo inferido do valor passado.
 */
export type PluginStateValue<Declared, Given> = unknown extends Declared ? Given : Declared

/**
 * Estado por app e por plugin, compartilhado entre os hooks (`beforeInitialize`
 * → `onRequest` → `onClose`...). Cada `app.use(plugin)` ganha um slot próprio:
 * dois apps (ou dois registros) nunca compartilham valores. Substitui o
 * `WeakMap` de módulo indexado pelo contexto que os plugins usavam.
 *
 * Nos hooks por pedido: `args.state`. Nos de ciclo de vida: 4º argumento
 * (`(app, context, logger, state)`). Os dois são o mesmo objeto.
 *
 * Tipagem: declare o schema no builder com `Plugin.create(...).state<{ hits: number }>()`;
 * os hooks recebem `PluginState<{ hits: number }>` e `get('hits')` é
 * `number | undefined`, sem casts. Chaves fora do schema não compilam.
 */
export class PluginState<S extends object = Record<string, unknown>> {
  readonly #values: Map<PropertyKey, unknown>

  constructor() {
    this.#values = new Map()
  }

  /** Valor guardado em `key` (`undefined` se não houver). */
  get<K extends keyof S & string>(key: K): S[K] | undefined {
    return this.#values.get(key) as S[K] | undefined
  }

  /** Guarda `value` em `key` e o devolve. */
  set<K extends keyof S & string, V extends S[K]>(key: K, value: V): PluginStateValue<S[K], V> {
    this.#values.set(key, value)
    return value as PluginStateValue<S[K], V>
  }

  /** Valor de `key`, criado com `init()` na primeira chamada. */
  ensure<K extends keyof S & string, V extends S[K]>(key: K, init: () => V): PluginStateValue<S[K], V> {
    if (this.#values.has(key)) return this.#values.get(key) as PluginStateValue<S[K], V>
    return this.set(key, init())
  }

  has(key: keyof S & string): boolean {
    return this.#values.has(key)
  }

  delete(key: keyof S & string): boolean {
    return this.#values.delete(key)
  }
}
