import type { AnyAsterflow } from 'asterflow'
import type { HookArgs, HookDefinition, HookEvent, HookInputMap, HookOptions, HookOwner, HookResult, RunnableHook } from '../types/hooks'
import type { PluginProps } from '../types/plugin'
import type { ResolvedPlugin } from './ResolvedPlugin'

/**
 * A `HookDefinition` bound to the `ResolvedPlugin` that registered it: the
 * per-plugin args (`instance`, `plugin`, `context`, `logger`, `state`) are
 * filled here, so `HookRunner` only supplies the event input.
 *
 * @typeParam Props - Plugin definition the handler is typed against.
 * @typeParam E - Hook event.
 */
export class BoundHook<Props extends PluginProps, E extends HookEvent> implements RunnableHook<E> {
  readonly #plugin: ResolvedPlugin<Props>
  readonly #definition: HookDefinition<Props, E>

  /**
   * @param plugin - Resolved plugin that owns the hook.
   * @param definition - Definition created by `Plugin.on()`.
   */
  constructor(plugin: ResolvedPlugin<Props>, definition: HookDefinition<Props, E>) {
    this.#plugin = plugin
    this.#definition = definition
  }

  /** Event of the hook. */
  get event(): E {
    return this.#definition.event
  }

  /** Plugin that registered the hook. */
  get owner(): HookOwner {
    return this.#plugin
  }

  /** Ordering options of the hook. */
  get options(): Readonly<HookOptions> {
    return this.#definition.options
  }

  /**
   * Runs the handler with the event input merged with the plugin args (cached
   * per instance by `ResolvedPlugin.hookBaseArgs()`).
   *
   * Not `async`: a sync handler costs no `Promise`. Its return value is passed
   * through as is (a value or a thenable) and a sync throw propagates to the
   * caller (the `HookRunner` strategies turn it into a rejection).
   *
   * @param instance - The AsterFlow `instance` dispatching the event.
   * @param input - Caller-supplied input of the event.
   * @returns What the handler returned (not awaited).
   */
  invoke(instance: AnyAsterflow, input: HookInputMap[E]): HookResult<E> {
    const base = this.#plugin.hookBaseArgs(instance)
    // Named fields after a single spread: V8 clones the input shape at once and adds known
    // properties (about 4x faster than spreading both objects).
    const args: HookArgs<Props, E> = { ...input, instance: base.instance, plugin: base.plugin, context: base.context, logger: base.logger, state: base.state }
    return this.#definition.handler(args)
  }
}
