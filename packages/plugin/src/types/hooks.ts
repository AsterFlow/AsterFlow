import type { AnyAsterRequest } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import type { Method, MethodProps } from '@asterflow/router'
import type { AnyAsterflow, ExtendedAsterflow, RouteEntry, RouteMatch } from 'asterflow'
/* Type-only references to the classes (erased at runtime). */
import type { PluginState } from '../controllers/PluginState'
import type { ResolvedPlugin } from '../controllers/ResolvedPlugin'
import type { BivariantCallback, InferStateProps, PluginContext, PluginLogger, PluginProps } from './plugin'

/** Lifecycle events: run once per `listen()` / `close()` cycle. */
export type LifecycleHookEvent = 'beforeInitialize' | 'afterInitialize' | 'beforeClose' | 'onClose'

/** Request events: run for every request handled by the app. */
export type RequestHookEvent = 'onRequest' | 'onResponse' | 'onSend' | 'onFinal'

/** Every event a plugin can listen to with `Plugin.on()`. */
export type HookEvent = LifecycleHookEvent | RequestHookEvent

/** Matched route seen by the hooks; `router.definition.extensions` carries the `RouteExtensions` (augmentation). */
export type HookRoute = RouteEntry<string, Method<MethodProps>>

/** Core `RouteMatch` seen by the hooks. */
export type HookRouteMatch = RouteMatch<HookRoute>

/** Input of the lifecycle hooks supplied by the caller of `HookRunner.run()`: nothing besides the per-plugin args. */
export type LifecycleHookInput = Record<never, never>

/** Request data supplied by the core to every request hook. */
export interface RequestHookInput {
  /** `undefined` when no route matched: the hooks also cover 404 responses. */
  router?: HookRoute
  /**
   * The request `RouteMatch` (`entry`, `route`, `params`, `url`), the same object the
   * core uses for `request.url`: reading `match.params` does not re-parse.
   * `undefined` when no route matched.
   */
  match?: HookRouteMatch
  /** The public `AsterRequest` type (any runtime). */
  request: AnyAsterRequest
  /** Current response of the request (in `onSend`, the one produced by the previous hook). */
  response: AsterResponse
}

/** Request data supplied to `onFinal`: the request input plus the send failure, if any. */
export interface FinalHookInput extends RequestHookInput {
  /** Send failure (aborted stream, `send` that threw), if any. */
  error?: unknown
}

/** Caller-supplied input of each event (the part that does not depend on the plugin). */
export interface HookInputMap {
  /** Before the app starts listening. */
  beforeInitialize: LifecycleHookInput
  /** After the app started listening. */
  afterInitialize: LifecycleHookInput
  /** Start of `app.close()`, before the server stops. */
  beforeClose: LifecycleHookInput
  /** End of `app.close()`, after the server stopped. */
  onClose: LifecycleHookInput
  /** Start of every request; returning an `AsterResponse` short-circuits the route. */
  onRequest: RequestHookInput
  /** After the route handler, before `onSend`. */
  onResponse: RequestHookInput
  /** Every response right before it is sent; returning an `AsterResponse` replaces it. */
  onSend: RequestHookInput
  /** After the response was sent (observe only). */
  onFinal: FinalHookInput
}

/** What a handler of each event may return. */
export interface HookResultMap {
  /** Ignored. */
  beforeInitialize: void
  /** Ignored. */
  afterInitialize: void
  /** Ignored. */
  beforeClose: void
  /** Ignored. */
  onClose: void
  /** An `AsterResponse` stops the chain and is sent instead of running the route. */
  onRequest: AsterResponse | void
  /** Ignored. */
  onResponse: void
  /** An `AsterResponse` replaces the response for the next hooks and for the send. */
  onSend: AsterResponse | void
  /** Ignored. */
  onFinal: void
}

/** What `HookRunner.run(event, ...)` resolves to for each event. */
export interface HookRunResultMap {
  /** Nothing. */
  beforeInitialize: void
  /** Nothing. */
  afterInitialize: void
  /** Nothing. */
  beforeClose: void
  /** Nothing. */
  onClose: void
  /** The short-circuit response, or `undefined` when every hook passed. */
  onRequest: AsterResponse | undefined
  /** Nothing. */
  onResponse: void
  /** The response that must be sent (possibly replaced, or the standard 500). */
  onSend: AsterResponse
  /** Nothing. */
  onFinal: void
}

/** AsterFlow `instance` seen by the hooks of a plugin: the declared instance plus the plugin extension. */
export type HookInstance<Props extends PluginProps> = ExtendedAsterflow<Props['instance']> & Props['extension']

/** Per-plugin args shared by every hook of the plugin `Props`. */
export interface HookBaseArgs<Props extends PluginProps> {
  /** The AsterFlow `instance` dispatching the event (with the plugin extensions). */
  instance: HookInstance<Props>
  /** This plugin, already resolved. */
  plugin: ResolvedPlugin<Props>
  /** Context of this plugin (config + decorate + derive). */
  context: PluginContext<Props>
  /** Logger of this plugin (`asterflow:<name>`), a child of the core logger. */
  logger: PluginLogger
  /** State of this plugin in this app (the same object in every hook). */
  state: PluginState<InferStateProps<Props>>
}

/**
 * The single args object received by a handler of `E` in the plugin `Props`.
 *
 * @typeParam Props - Plugin definition (flows from `Plugin.create()` through the builder).
 * @typeParam E - Hook event.
 * @example
 * ```ts
 * Plugin.create({ name: 'demo' }).state<{ hits: number }>()
 *   .on('beforeInitialize', ({ instance, context, logger, state }) => { state.set('hits', 0) })
 * ```
 */
export type HookArgs<Props extends PluginProps, E extends HookEvent> = HookInputMap[E] & HookBaseArgs<Props>

/** Value a handler of `E` may return (sync or async). */
export type HookResult<E extends HookEvent> = HookResultMap[E] | Promise<HookResultMap[E]>

/**
 * Handler of `E` in the plugin `Props`, as accepted by `Plugin.on()`. A plain
 * function type: a handler whose parameter does not accept `HookArgs<Props, E>`
 * is rejected.
 *
 * @typeParam Props - Plugin definition.
 * @typeParam E - Hook event.
 */
export type HookHandler<Props extends PluginProps, E extends HookEvent> = (args: HookArgs<Props, E>) => HookResult<E>

/**
 * Storage form of a `HookHandler` inside a `HookDefinition`. Bivariant
 * (method-signature trick) only here: the definitions live on the plugin, and
 * `Plugin<{ config: { a: number } }>` must stay assignable to the base
 * `Plugin<PluginProps>` accepted by `app.use()`. Handlers are still checked
 * strictly when they enter through `Plugin.on()`.
 *
 * @typeParam Props - Plugin definition.
 * @typeParam E - Hook event.
 */
export type StoredHookHandler<Props extends PluginProps, E extends HookEvent> = BivariantCallback<[args: HookArgs<Props, E>], HookResult<E>>

/**
 * Position of a hook among the hooks of every plugin. Final order: `order`
 * (`'first'`, default, `'last'`), then `priority` (higher first, default 0), then
 * registration order.
 */
export interface HookOptions {
  /** Group of the hook: `'first'`, default (unset) or `'last'`. */
  order?: 'first' | 'last'
  /** Priority inside the group (higher first, default 0). */
  priority?: number
  /**
   * `onSend` only: runs after every non-final `onSend`, over the response that
   * is actually sent (including the 500 that replaces a hook that threw).
   */
  final?: boolean
}

/** Options accepted by `Plugin.on(event, ...)`: `final` exists only for `onSend`. */
export type HookOptionsFor<E extends HookEvent> = E extends 'onSend' ? HookOptions : Omit<HookOptions, 'final'>

/**
 * A hook registered by `Plugin.on()`: the event, the typed handler and its options.
 *
 * @typeParam Props - Plugin definition the handler is typed against.
 * @typeParam E - Hook event.
 */
export interface HookDefinition<Props extends PluginProps, E extends HookEvent> {
  /** Event the handler listens to. */
  readonly event: E
  /** The handler (bivariant storage form, see `StoredHookHandler`). */
  readonly handler: StoredHookHandler<Props, E>
  /** Ordering options (`{}` when registered without options). */
  readonly options: Readonly<HookOptions>
}

/** Hooks of a plugin grouped by event, in registration order. */
export type PluginHookTable<Props extends PluginProps> = {
  [E in HookEvent]: readonly HookDefinition<Props, E>[]
}

/** Minimal view of the plugin that owns a runnable hook (used for error logs). */
export interface HookOwner {
  /** Plugin name. */
  readonly name: string
  /** Plugin logger. */
  readonly logger: PluginLogger
}

/**
 * A hook with its plugin args already bound: the erased form consumed by
 * `HookRunner`. It no longer depends on the plugin `Props`, so hooks of every
 * plugin share one list per event without losing the event typing.
 *
 * @typeParam E - Hook event.
 */
export interface RunnableHook<E extends HookEvent> {
  /** Event of the hook. */
  readonly event: E
  /** Plugin that registered the hook. */
  readonly owner: HookOwner
  /** Ordering options. */
  readonly options: Readonly<HookOptions>
  /**
   * Runs the handler.
   *
   * @param instance - The AsterFlow `instance` dispatching the event.
   * @param input - Caller-supplied input of the event.
   * @returns What the handler returned, as is: a plain value for a sync handler
   * or its `Promise` (typed by `HookResultMap`). A sync handler that throws
   * throws here; the strategies turn that into a rejection of `run()`.
   */
  invoke(instance: AnyAsterflow, input: HookInputMap[E]): HookResult<E>
}

/**
 * Bound hooks of one plugin, per event (built once by `ResolvedPlugin`).
 */
export type RunnableHookTable = {
  readonly [E in HookEvent]: readonly RunnableHook<E>[]
}

/**
 * Anything that exposes runnable hooks per event (a `ResolvedPlugin`).
 */
export interface HookSource extends HookOwner {
  /**
   * Hooks of `event`, in registration order. Implementations return the same
   * (cached) list on every call.
   *
   * @param event - Hook event.
   * @returns The bound hooks of the event.
   */
  runnable<E extends HookEvent>(event: E): readonly RunnableHook<E>[]
}

/**
 * Dispatch strategy of each event, as a callable table (one entry per event).
 * What a strategy resolves to is fixed by the strategy (`HookRunResultMap`).
 */
export type HookStrategyTable = {
  [E in HookEvent]: (input: HookInputMap[E]) => Promise<HookRunResultMap[E]>
}

/**
 * Core services the `HookRunner` needs to dispatch request hooks.
 */
export interface HookRunnerOptions {
  /** AsterFlow `instance` passed to every hook. */
  instance: AnyAsterflow
  /**
   * Tells whether a hook return value is a response (`isAsterResponse` from `@asterflow/response`).
   *
   * @param value - Value returned by a hook.
   * @returns `true` for an `AsterResponse`.
   */
  isResponse(value: unknown): value is AsterResponse
  /**
   * Builds the standard 500 that replaces the response when an `onSend` hook throws.
   *
   * @param error - What the hook threw.
   * @returns The 500 response.
   */
  createErrorResponse(error: unknown): AsterResponse
}
