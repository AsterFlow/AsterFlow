import type { ClassRegistry } from './ClassRegistry'
import { PluginConfigError } from '../controllers/PluginConfigError'
import type { MixinPhaseStage, MixinSource, MixinTargets } from '../types/mixin'

/**
 * Raised when a plugin or a mixin is registered after the first `listen()`: call `use()`
 * before it. Conflicts between mixins raise `MixinConflictError` instead.
 */
export class MixinPhaseError extends Error {
  // `name` is assigned in the constructor (no class field) for the same coverage
  // reason documented on `MixinConflictError`.
  /**
   * @param message - Error message.
   * @param options - Standard error options (`cause`).
   */
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MixinPhaseError'
  }
}

/**
 * The registration phase of one app, made explicit: `register` (on every `use()`),
 * `lock` (once, on the first `listen()`: compiles every target so conflicts
 * surface there) and `upgrade` (swaps the prototype of the instances that
 * already exist: the instance, its driver, the driver upgrade registry and the loggers).
 *
 * @example
 * ```ts
 * const phase = new MixinPhase(app.classes)
 * phase.register(resolved)
 * phase.upgrade({ instance: app, driver, upgrades: driver.upgrades, loggers: [app.logger, driver.logger] })
 * ```
 * @internal
 */
export class MixinPhase {
  readonly #registry: ClassRegistry
  #stage: MixinPhaseStage
  /** Plugin registered under each name. */
  readonly #plugins: Map<string, object>

  /**
   * @param registry - Class registry of the app.
   */
  constructor(registry: ClassRegistry) {
    this.#registry = registry
    this.#stage = 'register'
    this.#plugins = new Map()
  }

  /** Current stage: `'register'`, `'locked'` or `'upgraded'`. */
  get stage(): MixinPhaseStage {
    return this.#stage
  }

  /**
   * Registers a plugin: its name and its mixins.
   *
   * @param source - Plugin being used (usually a `ResolvedPlugin`).
   * @throws {MixinPhaseError} After `lock()`, even without mixins: the context values and the
   * initialization hooks of the plugin only run inside `listen()`.
   * @throws {PluginConfigError} When another plugin has the same name: `app.plugin()`,
   * `Mixin.context()` and `optionalDependency()` look plugins up by name.
   */
  register(source: MixinSource): void {
    if (this.#stage !== 'register') {
      throw new MixinPhaseError(`Cannot use the plugin "${source.name}" after listen(): its context and hooks are prepared there; call use() before listen()`)
    }
    const { name, source: plugin = source } = source
    const registered = this.#plugins.get(name)
    if (registered !== undefined && registered !== plugin) {
      throw new PluginConfigError(`Two different plugins are named "${name}": rename one of them. To use one plugin twice, pass the same object to app.use() with each config`)
    }
    this.#plugins.set(name, plugin)
    for (const mixin of source.mixins) this.#registry.register(mixin, source.name)
  }

  /**
   * Locks the registry and compiles every target (no-op once locked).
   *
   * @throws {MixinConflictError} On conflicting mixins.
   */
  lock(): void {
    if (this.#stage !== 'register') return
    this.#registry.lock()
    this.#stage = 'locked'
  }

  /**
   * Upgrades the declared targets to the compiled classes (no-op once upgraded
   * or when no mixin was registered). Locks first when needed: this is what the
   * core runs on `listen()`.
   *
   * The stage only becomes `'upgraded'` after every target was upgraded: when
   * an upgrade throws, the phase stays `'locked'` and a retry upgrades again
   * (`ClassRegistry.upgrade` is idempotent for instances already upgraded).
   *
   * @param targets - Instances created before the lock.
   */
  upgrade(targets: MixinTargets): void {
    this.lock()
    if (this.#stage === 'upgraded') return
    if (this.#registry.size > 0) {
      this.#registry.upgrade(targets.instance)
      this.#registry.upgrade(targets.driver)
      this.#registry.upgrade(targets.upgrades)
      for (const logger of new Set(targets.loggers)) this.#registry.upgrade(logger)
    }
    this.#stage = 'upgraded'
  }
}
