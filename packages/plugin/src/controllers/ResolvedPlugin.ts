import type { AnyAsterflow } from 'asterflow'
import { BoundHook } from './BoundHook'
import { PluginConfigError } from './PluginConfigError'
import { PluginState } from './PluginState'
import type { HookBaseArgs, HookEvent, HookInstance, HookSource, PluginHookTable, RunnableHook, RunnableHookTable } from '../types/hooks'
import type {
  ExtensionFn,
  InferStateProps,
  OptionalDependency,
  PluginContext,
  PluginLogger,
  PluginMixin,
  PluginProps,
  ResolvedPluginInit,
  Resolver
} from '../types/plugin'

/**
 * A plugin registered in one app: created by `Plugin.build()` on every
 * `app.use()`, it owns the materialized context, the logger and the
 * `PluginState` of that registration, and exposes its hooks already bound
 * (`runnable(event)`) for the `HookRunner`.
 *
 * @typeParam Props - Plugin definition, inherited from the `Plugin` builder.
 * @internal
 */
export class ResolvedPlugin<const Props extends PluginProps = PluginProps> implements HookSource {
  /** Plugin name. */
  readonly name: Props['path']
  /**
   * Materialized context (config + decorate + derive). The decorate/derive
   * values exist only after `resolve()` (called by the core on `listen()`).
   */
  readonly context: PluginContext<Props>
  /** Hooks of the plugin grouped by event, in registration order. */
  readonly hooks: PluginHookTable<Props>
  /** Resolvers merged into the context by `resolve()`. */
  readonly resolvers: readonly Resolver[]
  /** Mixins of the plugin. */
  readonly mixins: readonly PluginMixin[]
  /** `false`: the context stays out of the flattened `plugins` object (see `Plugin.flatten()`). */
  readonly flatten: boolean
  /** Optional dependencies (`Plugin.optionalDependency()`). */
  readonly dependencies: readonly OptionalDependency[]
  /** Plugin logger (`asterflow:<name>`). */
  readonly logger: PluginLogger
  /** State of this plugin in this app, shared by all its hooks. */
  readonly state: PluginState<InferStateProps<Props>>
  /** The `Plugin` this registration was built from. */
  readonly source: object
  readonly #extension: ExtensionFn<Props> | undefined
  /** Hooks bound once at construction: `runnable()` returns these stable lists. */
  readonly #runnable: RunnableHookTable
  /** Base args built for `#baseInstance` (reused while the instance does not change). */
  #baseArgs: HookBaseArgs<Props> | undefined = undefined
  /** Context before the first `resolve()`: every later one starts from it again. */
  #initialContext: Readonly<Record<string, unknown>> | undefined = undefined
  /** Plugin that added each extension member, per app. */
  static readonly #members = new WeakMap<object, Map<string, object>>()
  /** Instance `#baseArgs` was built for. */
  #baseInstance: AnyAsterflow | undefined = undefined

  /**
   * @param init - Everything the plugin is built from (see `Plugin.build()`).
   */
  constructor(init: ResolvedPluginInit<Props>) {
    this.name = init.name
    this.source = init.source
    this.context = ResolvedPlugin.#pendingContext<Props>(init.config)
    this.hooks = init.hooks
    this.resolvers = init.resolvers
    this.mixins = init.mixins
    this.flatten = init.flatten
    this.dependencies = init.dependencies
    this.logger = init.logger
    this.state = new PluginState()
    this.#extension = init.extension
    this.#runnable = {
      beforeInitialize: this.#bind('beforeInitialize'),
      afterInitialize: this.#bind('afterInitialize'),
      beforeClose: this.#bind('beforeClose'),
      onClose: this.#bind('onClose'),
      onRequest: this.#bind('onRequest'),
      onResponse: this.#bind('onResponse'),
      onSend: this.#bind('onSend'),
      onFinal: this.#bind('onFinal')
    }
  }

  /**
   * Runs the resolvers (`decorate`/`derive`) in order, merging each result into `context`.
   * Runs on every `listen()`, each time from the context as it was before the first one.
   *
   * @returns Resolves once the context is complete.
   */
  async resolve(): Promise<void> {
    const context: Record<string, unknown> = this.context
    this.#initialContext ??= { ...context }
    for (const key of Object.keys(context)) delete context[key]
    Object.assign(context, this.#initialContext)
    for (const resolver of this.resolvers) Object.assign(context, await resolver(context))
  }

  /**
   * App extension declared by `.extends()` (`{}` when there is none).
   *
   * @param instance - The AsterFlow `instance` the plugin was registered in.
   * @returns The members to assign onto the instance.
   * @throws {PluginConfigError} When a member already exists on the app.
   */
  extend(instance: AnyAsterflow): Partial<Props['extension']> {
    if (!this.#extension) return {}
    const members = this.#extension({ instance: ResolvedPlugin.#declaredInstance<Props>(instance), context: this.context, logger: this.logger })
    let owners = ResolvedPlugin.#members.get(instance)
    if (!owners) ResolvedPlugin.#members.set(instance, owners = new Map())
    for (const key of Object.keys(members)) {
      // The same plugin used twice replaces its own members.
      if (key in instance && owners.get(key) !== this.source) {
        throw new PluginConfigError(`Plugin "${this.name}" cannot add "${key}" to the app: it already exists. Rename the member returned by .extends()`)
      }
      owners.set(key, this.source)
    }
    return members
  }

  /**
   * Hooks of `event` bound to this plugin, in registration order. The list is
   * built once in the constructor: every call returns the same array.
   *
   * @typeParam E - Hook event.
   * @param event - Hook event.
   * @returns The runnable hooks.
   */
  runnable<E extends HookEvent>(event: E): readonly RunnableHook<E>[] {
    return this.#runnable[event]
  }

  /**
   * Binds the definitions of `event` to this plugin.
   *
   * @param event - Hook event.
   * @returns One `BoundHook` per definition, in registration order.
   */
  #bind<E extends HookEvent>(event: E): readonly BoundHook<Props, E>[] {
    const bound: BoundHook<Props, E>[] = []
    for (const definition of this.hooks[event]) bound.push(new BoundHook(this, definition))
    return bound
  }

  /**
   * Per-plugin part of the args of every hook. Built once per instance and
   * reused (every field is a stable reference: the hook args are a fresh
   * spread of it, so handlers never share a mutable args object).
   *
   * @param instance - The AsterFlow `instance` dispatching the event.
   * @returns `instance`, `plugin`, `context`, `logger` and `state` (frozen, cached).
   */
  hookBaseArgs(instance: AnyAsterflow): HookBaseArgs<Props> {
    if (this.#baseArgs !== undefined && this.#baseInstance === instance) return this.#baseArgs
    const args: HookBaseArgs<Props> = Object.freeze({ instance: ResolvedPlugin.#declaredInstance<Props>(instance), plugin: this, context: this.context, logger: this.logger, state: this.state })
    this.#baseArgs = args
    this.#baseInstance = instance
    return args
  }

  /**
   * Views the instance as the type the plugin declared in
   * `Plugin.create<Path, Instance>()`.
   *
   * @remarks Unavoidable cast: `Instance` and the extension are a compile-time
   * contract between the plugin and the `app.use()` chain, and the runtime
   * object is the same one either way.
   * @param instance - The AsterFlow `instance` dispatching the event.
   * @returns The same object, typed as the declared instance.
   */
  static #declaredInstance<Props extends PluginProps>(instance: AnyAsterflow): HookInstance<Props> {
    return instance as HookInstance<Props>
  }

  /**
   * Creates the context object from the merged config.
   *
   * @remarks Unavoidable cast. The `decorate`/`derive` values only exist after
   * `resolve()` (on `listen()`), and they are merged into this same object in
   * place: the `.extends()` function, `Mixin.context()` and the core keep a
   * reference to it from `app.use()` on, so a separate, fully typed object
   * created by `resolve()` would never reach them. The resolvers return untyped
   * records (`Resolver`), so the completed context is never provable either;
   * the type is the documented contract that the values are read after `listen()`.
   * @param config - Config merged over the defaults.
   * @returns The context object (decorate/derive keys filled by `resolve()`).
   */
  static #pendingContext<Props extends PluginProps>(config: Partial<Props['config']>): PluginContext<Props> {
    return { ...config } as PluginContext<Props>
  }
}
