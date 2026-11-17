import type { AnyAsterflow, ExtendedAsterflow } from 'asterflow'
import type {
  AnyPluginHooks,
  DefaultPluginProps,
  DefinedPluginHooks,
  ExtensionFn,
  HookOptions,
  InferRequiredProps,
  InferStateProps,
  OptionalDependency,
  PluginLogger,
  PatchProps,
  PluginContext,
  PluginProps,
  ResolvedPlugin,
  Resolver
} from '../types/plugin'
import type { Prettify } from '@asterflow/router'
import type { AnyClass, Mixin } from '../mixin/Mixin'

type Hooks<Props extends PluginProps> = DefinedPluginHooks<ExtendedAsterflow<Props['instance']>, PluginContext<Props>, Props['extension'], InferStateProps<Props>>

export class Plugin<const Props extends PluginProps = DefaultPluginProps> {
  /**
   * Opções de cada handler registrado por `on(event, fn, options)`. Fica fora
   * de `hooks` para o formato dos arrays não mudar; o core as lê ao ordenar.
   */
  static readonly hookMeta = new WeakMap<object, HookOptions>()

  /** Opções de um handler (`{}` quando registrado sem opções ou direto em `hooks`). */
  static hookOptions(handler: unknown): HookOptions {
    return (typeof handler === 'function' && Plugin.hookMeta.get(handler)) || {}
  }

  resolvers: Resolver[] = []
  readonly defaultConfig: Partial<Props['config']> = {}
  hooks: AnyPluginHooks = {}
  mixins: readonly (Mixin | AnyClass)[] = []
  #extensionFn?: ExtensionFn<Props>
  #flatten: boolean
  #dependencies: OptionalDependency[] = []

  private constructor(readonly name: Props['path'], flatten = true) {
    this.#flatten = flatten
  }

  /**
   * Ponto de entrada: `Plugin.create({ name })`. `flatten: false` tira o
   * contexto do plugin do objeto `plugins` achatado dos handlers (fica só
   * em `app.plugin(plugin)`), evitando colisão de chaves com outros plugins.
   */
  static create<const Path extends string, Instance extends AnyAsterflow = AnyAsterflow>(
    { name, flatten }: { name: Path, flatten?: boolean }
  ): Plugin<PatchProps<DefaultPluginProps, { path: Path, instance: Instance }>> {
    return new Plugin(name, flatten)
  }

  /** `true` (padrão) quando o contexto entra no objeto `plugins` achatado dos handlers. */
  get flattened(): boolean {
    return this.#flatten
  }

  /** Igual a `Plugin.create({ name, flatten })`. */
  flatten(enabled: boolean): this {
    this.#flatten = enabled
    return this
  }

  /** Dependências opcionais declaradas por `optionalDependency()`. */
  get dependencies(): readonly OptionalDependency[] {
    return this.#dependencies
  }

  /**
   * Dependência opcional de outro plugin: quando `plugin` (ou o nome) **não**
   * estiver registrado no app, as chaves `requiresWhenAbsent` passam a ser
   * obrigatórias na config, e o `listen()` lança `PluginConfigError` se
   * faltarem. Checado em runtime: o tipo do `app.use()` não sabe quais
   * plugins o app terá (a ordem dos `use()` é livre), então declare essas
   * chaves como opcionais na config. O tipo só aceita chaves **opcionais**
   * do contexto (`OptionalKeys`): uma chave inexistente ou já obrigatória é
   * erro de compilação.
   */
  optionalDependency<const K extends OptionalKeys<PluginContext<Props>>>(plugin: { name: string } | string, options: { requiresWhenAbsent: readonly K[] }): this {
    this.#dependencies = [...this.#dependencies, { plugin: typeof plugin === 'string' ? plugin : plugin.name, requiresWhenAbsent: options.requiresWhenAbsent }]
    return this
  }

  /** Defaults achatados no contexto: `build()` faz `{ ...defaultConfig, ...config }`. */
  config<C extends object>(defaultConfig: C): Plugin<PatchProps<Props, { config: Prettify<C & Props['config']> }>>
  /**
   * Depois de `.requires<R>()`: `.config<T>(defaults)` com o tipo completo
   * `T` e defaults sem as chaves obrigatórias (`Omit<T, keyof R>`), sem cast.
   */
  config<C extends object>(defaultConfig: Omit<C, keyof InferRequiredProps<Props>>): Plugin<PatchProps<Props, { config: Prettify<C & Props['config']> }>>
  config(defaultConfig: object): unknown {
    Object.assign(this.defaultConfig, defaultConfig)
    return this
  }

  /**
   * Chaves de config sem default (ex.: segredos): `app.use(plugin)` sem elas
   * é erro de compilação. Só tipo; valide em runtime se precisar.
   */
  requires<R extends object>(): Plugin<PatchProps<Props, { config: Prettify<R & Props['config']>, required: Prettify<R & (Props extends { required: infer Prev extends object } ? Prev : {})> }>>
  requires(): unknown {
    return this
  }

  /**
   * Declara o schema do `PluginState` do plugin (só tipo): os hooks recebem
   * `PluginState<S>` (`args.state` e o 4º argumento dos de ciclo de vida) e
   * `state.get('chave')` sai tipado, sem casts. Chamadas seguintes se fundem.
   */
  state<S extends object>(): Plugin<PatchProps<Props, { state: Prettify<S & (Props extends { state: infer Prev extends object } ? Prev : {})> }>>
  state(): unknown {
    return this
  }

  /** Valor estático no contexto do plugin. */
  decorate<Key extends string, Value>(key: Key, value: Value): Plugin<PatchProps<Props, { decorate: Prettify<Props['decorate'] & Record<Key, Value>> }>>
  decorate(key: string, value: unknown): unknown {
    this.resolvers = [...this.resolvers, async () => ({ [key]: value })]
    return this
  }

  /** Valor derivado do contexto, resolvido no `listen()`. */
  derive<Key extends string, Value>(
    key: Key,
    resolve: (context: PluginContext<Props>) => Value | Promise<Value>
  ): Plugin<PatchProps<Props, { derive: Prettify<Props['derive'] & Record<Key, Awaited<Value>>> }>>
  derive(key: string, resolve: (context: PluginContext<Props>) => unknown): unknown {
    this.resolvers = [...this.resolvers, async (context: PluginContext<Props>) => ({ [key]: await resolve(context) })]
    return this
  }

  /**
   * Registra um handler de ciclo de vida; o core só chama plugins com hooks no
   * evento. `options` (`order`, `priority`, `final`) muda a posição do handler
   * entre os de todos os plugins; sem ele vale a ordem de registro.
   */
  on<Event extends keyof Hooks<Props>>(event: Event, handler: NonNullable<Hooks<Props>[Event]>[number], options?: HookOptions): this
  // `never`: a assinatura pública já validou o handler para o evento.
  on(event: keyof AnyPluginHooks, handler: never, options?: HookOptions): this {
    if (options) Plugin.hookMeta.set(handler, options)
    // Novos objetos (aqui e nos resolvers): um `build()` anterior não é afetado.
    this.hooks = { ...this.hooks, [event]: [...this.hooks[event] ?? [], handler] }
    return this
  }

  /** Propriedades/métodos adicionados à instância do AsterFlow; chamadas encadeadas se fundem. */
  extends<E extends Record<string, unknown>>(
    extensionFn: (app: Props['instance'], context: PluginContext<Props>, logger: PluginLogger) => E
  ): Plugin<PatchProps<Props, { extension: Prettify<Props['extension'] & E> }>>
  extends(extensionFn: ExtensionFn<Props>): unknown {
    const previous = this.#extensionFn
    this.#extensionFn = (app, context, logger) => ({ ...previous?.(app, context, logger), ...extensionFn(app, context, logger) })
    return this
  }

  /**
   * Reescritas de classes do framework (`Mixin.into(...)` ou classes com `@Mixin.target()`),
   * aplicadas só no app que fizer `app.use(plugin)`, ao chamar `listen()`.
   */
  mixin(...mixins: (Mixin | AnyClass)[]): this {
    this.mixins = [...this.mixins, ...mixins]
    return this
  }

  /** Contexto e hooks finais a partir da config do usuário. */
  build(config?: Partial<Props['config']>): ResolvedPlugin<Plugin<Props>>
  build(config?: Record<string, unknown>): unknown {
    return {
      name: this.name,
      context: { ...this.defaultConfig, ...config },
      hooks: this.hooks,
      _extensionFn: this.#extensionFn,
      resolvers: this.resolvers,
      mixins: this.mixins,
      flatten: this.#flatten,
      dependencies: this.#dependencies
    }
  }
}

/** Chaves opcionais (`?`) de `T`, como strings. */
export type OptionalKeys<T> = { [K in keyof T]-?: undefined extends T[K] ? K : never }[keyof T] & string

/** Config inválida detectada no `listen()` (ex.: chave exigida por `optionalDependency()`). */
export class PluginConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PluginConfigError'
  }

  /**
   * Confere as dependências opcionais de cada plugin: lança quando a
   * dependência está ausente e uma chave de `requiresWhenAbsent` é `undefined`.
   */
  static check(plugins: readonly { name: string, context: object, dependencies?: readonly OptionalDependency[] }[]): void {
    const names = new Set(plugins.map((plugin) => plugin.name))
    for (const plugin of plugins) {
      for (const dependency of plugin.dependencies ?? []) {
        if (names.has(dependency.plugin)) continue
        const missing = dependency.requiresWhenAbsent.filter((key) => (plugin.context as Record<string, unknown>)[key] === undefined)
        if (missing.length > 0) {
          throw new PluginConfigError(`Plugin "${plugin.name}" requires ${missing.map((key) => `"${key}"`).join(', ')} when plugin "${dependency.plugin}" is not registered`)
        }
      }
    }
  }
}
