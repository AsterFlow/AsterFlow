import type { AsterResponse } from '@asterflow/response'
import { isThenable } from '../utils'
import type { FinalHookInput, HookArgs, HookEntry, HookEvent, HookInputMap, HookInstance, HookResult, HookRunnerOptions, HookRunResultMap, HookTable, LifecycleHookInput, RequestHookInput } from '../types/hooks'
import type { AnyResolvedPlugin, PluginProps } from '../types/plugin'

/** Shared settled `Promise`: an event with nothing to wait for allocates none. */
const RESOLVED: Promise<undefined> = Promise.resolve(undefined)

/**
 * Registers the hooks of every plugin and runs them, in the order `order`,
 * then `priority` (higher first), then registration.
 *
 * A hook is awaited only when it returns a thenable. `onRequest` and `onSend`
 * run on every request, so they loop synchronously until a hook is async.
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
  readonly #instance: HookInstance<PluginProps>
  readonly #isResponse: HookRunnerOptions['isResponse']
  readonly #createErrorResponse: HookRunnerOptions['createErrorResponse']
  readonly #plugins: AnyResolvedPlugin[] = []
  /** Hooks of each event in the order they run, replaced by `add()`. */
  #hooks: HookTable

  /**
   * @param options - AsterFlow `instance` and response services.
   */
  constructor(options: HookRunnerOptions) {
    // Each plugin only sees its own declared instance type, which `app.use()` already checked.
    this.#instance = options.instance as HookInstance<PluginProps>
    this.#isResponse = options.isResponse
    this.#createErrorResponse = options.createErrorResponse
    this.#hooks = this.#table()
  }

  /**
   * Registers the hooks of a plugin.
   *
   * @param plugin - Plugin built by `Plugin.build()`.
   */
  add(plugin: AnyResolvedPlugin): void {
    this.#plugins.push(plugin)
    this.#hooks = this.#table()
  }

  /**
   * Hooks of `event` from every plugin, in the order they run (the same array until `add()`).
   *
   * @param event - Hook event.
   * @returns The ordered hooks.
   */
  hooks<E extends HookEvent>(event: E): readonly HookEntry<E>[] {
    return this.#hooks[event]
  }

  /**
   * Runs the hooks of `event`.
   *
   * @param event - Hook event.
   * @param input - Input of the event (`{}` for lifecycle events).
   * @returns The early response of `onRequest`, the response to send of `onSend`, nothing for the others.
   * @throws What a hook threw, always as a rejection. Failures of `onSend` and `onFinal` hooks are logged instead.
   */
  run<E extends HookEvent>(event: E, input: HookInputMap[E]): Promise<HookRunResultMap[E]>
  // The overload ties `input` to `event`. `FinalHookInput` is the widest one: lifecycle events pass `{}` and never read its fields.
  run(event: HookEvent, input: FinalHookInput): Promise<AsterResponse | void> {
    if (this.hooks(event).length === 0) return event === 'onSend' ? Promise.resolve(input.response) : RESOLVED
    try {
      if (event === 'onRequest') return this.#intercept(this.hooks(event), input, 0)
      if (event === 'onSend') return this.#pipe(this.hooks(event), input, 0, input.response)
      if (event === 'onFinal') return this.#settle(this.hooks(event), input)
      if (event === 'beforeClose' || event === 'onClose') return this.#collect(event, input)
      return this.#each(event, input)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  /** `onRequest`: the first hook that returns a response stops the chain. */
  #intercept(hooks: readonly HookEntry<'onRequest'>[], input: RequestHookInput, start: number): Promise<AsterResponse | undefined> {
    for (let index = start; index < hooks.length; index++) {
      const result = this.#call(hooks[index]!, input)
      if (isThenable(result)) return this.#resume(result, hooks, input, index + 1)
      if (this.#isResponse(result)) return Promise.resolve(result)
    }
    return RESOLVED
  }

  /** Awaits an async `onRequest` hook, then goes back to `#intercept()` for the `next` ones. */
  async #resume(pending: PromiseLike<AsterResponse | void>, hooks: readonly HookEntry<'onRequest'>[], input: RequestHookInput, next: number): Promise<AsterResponse | undefined> {
    const result = await pending
    if (this.#isResponse(result)) return result
    return next === hooks.length ? undefined : await this.#intercept(hooks, input, next)
  }

  /** `onSend`: a returned response replaces the current one; a failed hook replaces it with the standard 500. */
  #pipe(hooks: readonly HookEntry<'onSend'>[], input: RequestHookInput, start: number, response: AsterResponse): Promise<AsterResponse> {
    let current = response
    for (let index = start; index < hooks.length; index++) {
      const hook = hooks[index]!
      try {
        // The input is only copied once a hook replaced the response.
        const result = this.#call(hook, current === input.response ? input : { ...input, response: current })
        if (isThenable(result)) return this.#follow(result, hooks, input, index, current)
        if (this.#isResponse(result)) current = result
      } catch (error) {
        current = this.#fail(hook, input, error)
      }
    }
    return Promise.resolve(current)
  }

  /** Awaits the async `onSend` hook at `index`, then goes back to `#pipe()` for the next ones. */
  async #follow(pending: PromiseLike<AsterResponse | void>, hooks: readonly HookEntry<'onSend'>[], input: RequestHookInput, index: number, response: AsterResponse): Promise<AsterResponse> {
    let current = response
    try {
      const result = await pending
      if (this.#isResponse(result)) current = result
    } catch (error) {
      current = this.#fail(hooks[index]!, input, error)
    }
    return index + 1 === hooks.length ? current : await this.#pipe(hooks, input, index + 1, current)
  }

  /** Logs a failed `onSend` hook and builds the 500 that replaces the response. */
  #fail(hook: HookEntry<'onSend'>, input: RequestHookInput, error: unknown): AsterResponse {
    this.#log(hook, input, error)
    return this.#createErrorResponse(error)
  }

  /** `onFinal`: a failed hook is logged and the next ones still run. */
  async #settle(hooks: readonly HookEntry<'onFinal'>[], input: FinalHookInput): Promise<void> {
    for (const hook of hooks) {
      try {
        const result = this.#call(hook, input)
        if (isThenable(result)) await result
      } catch (error) {
        this.#log(hook, input, error)
      }
    }
  }

  /**
   * `beforeClose` and `onClose`: every hook runs before the error (or an
   * `AggregateError` of several) propagates, so a plugin that fails to clean up
   * does not keep the others from releasing their resources.
   */
  async #collect(event: 'beforeClose' | 'onClose', input: LifecycleHookInput): Promise<void> {
    const errors: unknown[] = []
    for (const hook of this.hooks(event)) {
      try {
        await this.#call(hook, input)
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, `${errors.length} ${event} hooks failed`)
  }

  /** `beforeInitialize`, `afterInitialize` and `onResponse`: one after the other; the first error stops the chain. */
  async #each<E extends 'beforeInitialize' | 'afterInitialize' | 'onResponse'>(event: E, input: HookInputMap[E]): Promise<void> {
    for (const hook of this.hooks(event)) {
      const result = this.#call(hook, input)
      if (isThenable(result)) await result
    }
  }

  /** Calls the handler with the input plus the args of its plugin; the result is not awaited. */
  #call<E extends HookEvent>({ owner, handler }: HookEntry<E>, input: HookInputMap[E]): HookResult<E> {
    // One spread followed by named fields is about 4x faster in V8 than spreading two objects.
    const args: HookArgs<PluginProps, E> = { ...input, instance: this.#instance, plugin: owner, context: owner.context, logger: owner.logger, state: owner.state }
    return handler(args)
  }

  /** Logs a failed hook with the logger of its plugin. */
  #log(hook: HookEntry<'onSend'> | HookEntry<'onFinal'>, { request }: RequestHookInput, error: unknown): void {
    hook.owner.logger.error(`${hook.event} hook failed`, error, { Method: request.getMethod(), Path: request.getPathname() })
  }

  /** Sorts the hooks of every event. A new table each time: a run in progress keeps the list it started with. */
  #table(): HookTable {
    return {
      beforeInitialize: this.#sort('beforeInitialize'),
      afterInitialize: this.#sort('afterInitialize'),
      beforeClose: this.#sort('beforeClose'),
      onClose: this.#sort('onClose'),
      onRequest: this.#sort('onRequest'),
      onResponse: this.#sort('onResponse'),
      onSend: this.#sort('onSend'),
      onFinal: this.#sort('onFinal')
    }
  }

  /** Collects the hooks of `event` in registration order and sorts them (the sort is stable). */
  #sort<E extends HookEvent>(event: E): readonly HookEntry<E>[] {
    const entries: HookEntry<E>[] = []
    for (const owner of this.#plugins) {
      for (const { handler, options } of owner.hooks[event]) entries.push({ event, owner, handler, options })
    }
    return entries.sort((a, b) => HookRunner.#rank(a) - HookRunner.#rank(b) || (b.options.priority ?? 0) - (a.options.priority ?? 0))
  }

  /** `'first'`, default, `'last'`, then the same three groups again for the `final` hooks of `onSend`. */
  static #rank({ event, options }: HookEntry<HookEvent>): number {
    const group = options.order === 'first' ? 0 : options.order === 'last' ? 2 : 1
    return event === 'onSend' && options.final === true ? group + 3 : group
  }
}
