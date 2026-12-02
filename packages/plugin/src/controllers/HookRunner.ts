import { HookStrategies } from './HookStrategies'
import type {
  HookEvent,
  HookInputMap,
  HookRunnerOptions,
  HookRunResultMap,
  HookSource,
  HookStrategyTable,
  RunnableHook
} from '../types/hooks'

/** Rank of each `HookOptions.order` (unset sits between `'first'` and `'last'`). */
const ORDER_RANK = { first: 0, default: 1, last: 2 } as const

/**
 * Cache slot of one event: the ordered hooks once computed.
 *
 * @typeParam E - Hook event.
 */
interface OrderSlot<E extends HookEvent> {
  /** Ordered hooks (`undefined` until first requested). */
  hooks?: readonly RunnableHook<E>[]
}

/**
 * Ordered hooks cached per event (one slot per event).
 */
type HookCache = { readonly [E in HookEvent]: OrderSlot<E> }

/**
 * A hook waiting to be sorted, with its sort keys.
 *
 * @typeParam E - Hook event.
 */
interface SortEntry<E extends HookEvent> {
  /** The hook. */
  hook: RunnableHook<E>
  /** `HookOptions.order` rank. */
  rank: number
  /** `1` for `final` `onSend` hooks (they run last), `0` otherwise. */
  final: number
  /** `HookOptions.priority` (higher first). */
  priority: number
  /** Registration sequence (plugin, then hook). */
  seq: number
}

/**
 * Dispatches the hooks of every registered plugin, one named strategy per event kind:
 *
 * - `onRequest` - short-circuit: the first hook that returns an `AsterResponse` stops the chain.
 * - `beforeInitialize`, `afterInitialize`, `onResponse` - sequential: each hook awaited in order; the first error stops the chain.
 * - `beforeClose`, `onClose` - collected: every hook runs, then the error (or an `AggregateError` of several) propagates.
 * - `onSend` - pipeline: a returned `AsterResponse` replaces the current one; `final` hooks run
 *   last; a hook that throws is logged and the response becomes the standard 500, which continues.
 * - `onFinal` - settled: a hook that throws is logged and the next hooks still run.
 *
 * Ordering (`order`, then `priority` desc, then registration) is computed once per
 * event and cached; `add()` and `invalidate()` clear the cache.
 *
 * @example
 * ```ts
 * const runner = new HookRunner({ instance: app, isResponse: isAsterResponse, createErrorResponse })
 * runner.add(plugin.build({ config, logger }))
 * const early = await runner.run('onRequest', { request, response, router, match })
 * ```
 * @internal
 */
export class HookRunner {
  readonly #sources: HookSource[]
  #cache: HookCache
  readonly #strategies: HookStrategies

  /**
   * @param options - AsterFlow `instance` and response services used by the strategies.
   */
  constructor(options: HookRunnerOptions) {
    this.#sources = []
    this.#cache = HookRunner.#emptyCache()
    this.#strategies = new HookStrategies(this, options)
  }

  /**
   * Registers the hooks of a resolved plugin and invalidates the order cache.
   *
   * @param source - Usually a `ResolvedPlugin`.
   */
  add(source: HookSource): void {
    this.#sources.push(source)
    this.invalidate()
  }

  /** Clears the cached order (call it when the plugins change). */
  invalidate(): void {
    this.#cache = HookRunner.#emptyCache()
  }

  /**
   * Hooks of `event` from every source, in dispatch order (cached).
   *
   * @param event - Hook event.
   * @returns The ordered hooks.
   */
  hooks<E extends HookEvent>(event: E): readonly RunnableHook<E>[] {
    const slot: OrderSlot<E> = this.#cache[event]
    slot.hooks ??= this.#order(event)
    return slot.hooks
  }

  /**
   * Dispatches `event` with its strategy.
   *
   * @param event - Hook event.
   * @param input - Caller-supplied input of the event (`{}` for lifecycle events).
   * @returns The strategy result (`HookRunResultMap`).
   * @throws What a hook threw: see the strategies above. `onSend` and `onFinal` never reject.
   */
  run<E extends HookEvent>(event: E, input: HookInputMap[E]): Promise<HookRunResultMap[E]> {
    const strategies: HookStrategyTable = this.#strategies
    return strategies[event](input)
  }

  /**
   * Collects and sorts the hooks of `event`.
   *
   * @param event - Hook event.
   * @returns The hooks of every source, sorted.
   */
  #order<E extends HookEvent>(event: E): readonly RunnableHook<E>[] {
    const entries: SortEntry<E>[] = []
    for (const source of this.#sources) {
      for (const hook of source.runnable(event)) {
        entries.push({
          hook,
          rank: ORDER_RANK[hook.options.order ?? 'default'],
          final: event === 'onSend' && hook.options.final === true ? 1 : 0,
          priority: hook.options.priority ?? 0,
          seq: entries.length
        })
      }
    }
    entries.sort(HookRunner.#compare)
    return entries.map(HookRunner.#hookOf)
  }

  /**
   * @returns A cache with every slot empty.
   */
  static #emptyCache(): HookCache {
    return { beforeInitialize: {}, afterInitialize: {}, beforeClose: {}, onClose: {}, onRequest: {}, onResponse: {}, onSend: {}, onFinal: {} }
  }

  /**
   * Sort order: `final` last, then `order` rank, then `priority` desc, then registration.
   *
   * @param a - Sort entry.
   * @param b - Sort entry.
   * @returns Negative when `a` runs first.
   */
  static #compare<E extends HookEvent>(a: SortEntry<E>, b: SortEntry<E>): number {
    return a.final - b.final || a.rank - b.rank || b.priority - a.priority || a.seq - b.seq
  }

  /**
   * @param entry - Sort entry.
   * @returns Its hook.
   */
  static #hookOf<E extends HookEvent>(entry: SortEntry<E>): RunnableHook<E> {
    return entry.hook
  }

}
