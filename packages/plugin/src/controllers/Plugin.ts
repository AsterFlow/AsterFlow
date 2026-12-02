import type { AnyAsterflow } from 'asterflow'
import type { Prettify } from '@asterflow/router'
import { ResolvedPlugin } from './ResolvedPlugin'
import type { HookEvent, HookHandler, HookOptionsFor, PluginHookTable } from '../types/hooks'
import type {
  DefaultPluginProps,
  ExtensionArgs,
  ExtensionFn,
  InferRequiredProps,
  OptionalDependency,
  OptionalKeys,
  PatchProps,
  PluginBuildOptions,
  PluginContext,
  PluginMixin,
  PluginProps,
  Resolver
} from '../types/plugin'
import type { OptionalDependencyOptions, PluginCreateOptions, PluginDefinition, PluginRef } from '../types/pluginOptions'
import { mergeDefined } from '../utils'

/** Empty hook table: one empty list per event. */
const EMPTY_HOOKS = {
  beforeInitialize: [],
  afterInitialize: [],
  beforeClose: [],
  onClose: [],
  onRequest: [],
  onResponse: [],
  onSend: [],
  onFinal: []
} as const satisfies { [E in HookEvent]: readonly [] }

/**
 * Typed plugin builder. Immutable: every step returns a new `Plugin` whose `Props` carry
 * what was declared so far (config, decorate, derive, state, extension), so an exported
 * plugin can be extended without changing the original. The hook handlers registered
 * with `on()` receive those types.
 *
 * @typeParam Props - Plugin definition accumulated by the builder.
 * @remarks Type-state builder: the implementation signatures return `unknown`; the public
 * overloads are the only typed surface, and `test-d/hooks.test-d.ts` pins them.
 * @example
 * ```ts
 * const plugin = Plugin.create({ name: 'counter' })
 *   .config({ step: 1 })
 *   .state<{ hits: number }>()
 *   .on('onRequest', ({ context, state }) => { state.set('hits', (state.get('hits') ?? 0) + context.step) })
 * ```
 */
export class Plugin<const Props extends PluginProps = DefaultPluginProps> {
  readonly #definition: PluginDefinition<Props>

  private constructor(readonly name: Props['path'], definition: PluginDefinition<Props>) {
    this.#definition = definition
  }

  /** Defaults declared by `config()`. */
  get defaultConfig(): Readonly<Partial<Props['config']>> {
    return this.#definition.config
  }

  /** Hooks registered by `on()`, grouped by event. */
  get hooks(): PluginHookTable<Props> {
    return this.#definition.hooks
  }

  /** Mixins registered by `mixin()`. */
  get mixins(): readonly PluginMixin[] {
    return this.#definition.mixins
  }

  /**
   * Entry point. `flatten: false` keeps the plugin context out of the
   * flattened `plugins` object of the handlers (only `app.plugin(plugin)`
   * reads it), avoiding key collisions with other plugins.
   *
   * @typeParam Path - Plugin name.
   * @typeParam Instance - Type of the app the plugin applies to.
   * @param options - Name and `flatten`.
   * @returns An empty plugin builder.
   */
  static create<const Path extends string, Instance extends AnyAsterflow = AnyAsterflow>(
    { name, flatten }: PluginCreateOptions<Path>
  ): Plugin<PatchProps<DefaultPluginProps, { path: Path, instance: Instance }>> {
    return new Plugin(name, { config: {}, hooks: EMPTY_HOOKS, resolvers: [], mixins: [], dependencies: [], extension: undefined, flatten: flatten ?? true })
  }

  /** `true` (default) when the context joins the flattened `plugins` object of the handlers. */
  get flattened(): boolean {
    return this.#definition.flatten
  }

  /**
   * Same as `Plugin.create({ name, flatten })`.
   *
   * @param enabled - `false` keeps the context out of the flattened `plugins` object.
   */
  flatten(enabled: boolean): Plugin<Props> {
    return this.#with({ flatten: enabled })
  }

  /** Optional dependencies declared by `optionalDependency()`. */
  get dependencies(): readonly OptionalDependency[] {
    return this.#definition.dependencies
  }

  /**
   * Optional dependency on another plugin: when `plugin` (or the name) is
   * **not** registered in the app, the `requiresWhenAbsent` keys become
   * mandatory in the config and `listen()` throws `PluginConfigError` if they
   * are missing. Only **optional** context keys are accepted (`OptionalKeys`).
   *
   * @param plugin - The plugin (or its name) depended upon.
   * @param options - Keys required when it is absent.
   */
  optionalDependency<const K extends OptionalKeys<PluginContext<Props>>>(plugin: PluginRef | string, options: OptionalDependencyOptions<K>): Plugin<Props> {
    const dependency = { plugin: typeof plugin === 'string' ? plugin : plugin.name, requiresWhenAbsent: options.requiresWhenAbsent }
    return this.#with({ dependencies: [...this.#definition.dependencies, dependency] })
  }

  /**
   * Defaults merged into the context under the config of `app.use(plugin, config)`. An
   * option set to `undefined` keeps the default.
   *
   * @param defaultConfig - Default values.
   */
  config<C extends object>(defaultConfig: C): Plugin<PatchProps<Props, { config: Prettify<C & Props['config']> }>>
  /**
   * After `.requires<R>()`: `.config<T>(defaults)` with the full type `T` and
   * defaults without the required keys (`Omit<T, keyof R>`).
   *
   * @param defaultConfig - Default values without the required keys.
   */
  config<C extends object>(defaultConfig: Omit<C, keyof InferRequiredProps<Props>>): Plugin<PatchProps<Props, { config: Prettify<C & Props['config']> }>>
  config(defaultConfig: object): unknown {
    return this.#with({ config: { ...this.#definition.config, ...defaultConfig } })
  }

  /** Config keys without default (e.g. secrets): `app.use(plugin)` without them does not compile. Type only. */
  requires<R extends object>(): Plugin<PatchProps<Props, { config: Prettify<R & Props['config']>, required: Prettify<R & (Props extends { required: infer Prev extends object } ? Prev : {})> }>>
  requires(): unknown {
    return this
  }

  /**
   * Declares the `PluginState` schema (type only): hooks receive
   * `state: PluginState<S>` and `state.get('key')` is typed. Successive calls merge.
   */
  state<S extends object>(): Plugin<PatchProps<Props, { state: Prettify<S & (Props extends { state: infer Prev extends object } ? Prev : {})> }>>
  state(): unknown {
    return this
  }

  /**
   * Static value in the plugin context.
   *
   * @param key - Context key.
   * @param value - Value.
   */
  decorate<Key extends string, Value>(key: Key, value: Value): Plugin<PatchProps<Props, { decorate: Prettify<Props['decorate'] & Record<Key, Value>> }>>
  decorate(key: string, value: unknown): unknown {
    return this.#with({ resolvers: [...this.#definition.resolvers, () => ({ [key]: value })] })
  }

  /**
   * Value derived from the context, computed on every `listen()` from the original
   * config (a listen/close/listen cycle never derives from an already derived value).
   *
   * @param key - Context key.
   * @param resolve - Computes the value from the context resolved so far.
   */
  derive<Key extends string, Value>(
    key: Key,
    resolve: (context: PluginContext<Props>) => Value | Promise<Value>
  ): Plugin<PatchProps<Props, { derive: Prettify<Props['derive'] & Record<Key, Awaited<Value>>> }>>
  derive(key: string, resolve: (context: PluginContext<Props>) => unknown): unknown {
    const resolver = async (context: PluginContext<Props>) => ({ [key]: await resolve(context) })
    return this.#with({ resolvers: [...this.#definition.resolvers, resolver as Resolver] })
  }

  /**
   * Registers a hook handler. Every handler receives one typed args object
   * (`instance`, `plugin`, `context`, `logger`, `state`, plus the request data on
   * request events). `options` (`order`, `priority`, `final` for `onSend`) moves
   * the handler among the hooks of every plugin; without it registration order applies.
   *
   * @typeParam E - Hook event.
   * @param event - Hook event.
   * @param handler - Handler typed by the plugin `Props`.
   * @param options - Ordering options.
   * @returns The plugin with the hook.
   * @throws {TypeError} For an unknown event or a handler that is not a function.
   */
  on<E extends HookEvent>(event: E, handler: HookHandler<Props, E>, options?: HookOptionsFor<E>): Plugin<Props> {
    if (!Object.hasOwn(EMPTY_HOOKS, event)) throw new TypeError(`Plugin "${this.name}": unknown hook "${String(event)}". Hooks: ${Object.keys(EMPTY_HOOKS).join(', ')}`)
    if (typeof handler !== 'function') throw new TypeError(`Plugin "${this.name}": on('${event}', handler) expects a function`)
    const { hooks } = this.#definition
    return this.#with({ hooks: { ...hooks, [event]: [...hooks[event], { event, handler, options: { ...options } }] } })
  }

  /**
   * Properties/methods added to the AsterFlow app; chained calls merge.
   *
   * @typeParam E - Members added to the instance.
   * @param extensionFn - Receives `{ instance, context, logger }` and returns the extension.
   * @returns The plugin, typed with the merged extension.
   * @example
   * ```ts
   * Plugin.create({ name: 'hello' }).extends(({ instance, context }) => ({ hello: () => 'hi' }))
   * ```
   */
  extends<E extends Record<string, unknown>>(
    extensionFn: (args: ExtensionArgs<Props>) => E
  ): Plugin<PatchProps<Props, { extension: Prettify<Props['extension'] & E> }>>
  extends(extensionFn: ExtensionFn<Props>): unknown {
    const previous = this.#definition.extension
    return this.#with({ extension: previous ? (args) => ({ ...previous(args), ...extensionFn(args) }) : extensionFn })
  }

  /**
   * Framework class rewrites (`Mixin.into(...)` or classes with `@Mixin.target()`),
   * applied only to the app that calls `app.use(plugin)`, on `listen()`.
   *
   * @param mixins - Mixins to register.
   */
  mixin(...mixins: PluginMixin[]): Plugin<Props> {
    return this.#with({ mixins: [...this.#definition.mixins, ...mixins] })
  }

  /**
   * Resolves the plugin for one app registration (called by `app.use()`).
   *
   * @internal
   * @param options - User config and the plugin logger.
   * @returns A `ResolvedPlugin` with its own context and state.
   */
  build(options: PluginBuildOptions<Props>): ResolvedPlugin<Props> {
    return new ResolvedPlugin<Props>({
      ...this.#definition,
      name: this.name,
      source: this,
      config: mergeDefined(this.#definition.config, options.config),
      logger: options.logger
    })
  }

  /**
   * New plugin with the changes of one builder step.
   *
   * @param patch - Fields changed by the step.
   */
  #with(patch: Partial<PluginDefinition<Props>>): Plugin<Props> {
    return new Plugin(this.name, { ...this.#definition, ...patch })
  }
}
