import type { AnyAsterRequest } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import type { AnyAsterflow } from 'asterflow'
import { isThenable } from '../utils'
import type { HookRunner } from './HookRunner'
import type { HookEvent, HookInputMap, HookRunnerOptions, HookStrategyTable, RunnableHook } from '../types/hooks'

/** Shared settled `Promise` returned by the strategies when an event has no hooks. */
const RESOLVED: Promise<undefined> = Promise.resolve(undefined)

/**
 * The named strategy of every event, one method per event (`HookStrategyTable`):
 * each entry is checked against the input and result of its own event, and
 * `HookRunner.run()` calls it as a method (no `bind()`, no closures).
 *
 * Hot-path rules shared by every strategy:
 * - an event without hooks returns a settled `Promise` at once (no `async` frame);
 * - a hook result is awaited only when it is a thenable, so sync hooks cost no
 *   microtask turn;
 * - `onRequest` and `onSend`, which run on every request, loop synchronously and only
 *   enter an `async` method at a hook that returned a thenable;
 * - a sync throw of a hook always becomes a rejection of `run()` (never a sync throw to the caller).
 */
export class HookStrategies implements HookStrategyTable {
  readonly #runner: HookRunner
  readonly #instance: AnyAsterflow
  readonly #isResponse: HookRunnerOptions['isResponse']
  readonly #createErrorResponse: HookRunnerOptions['createErrorResponse']

  /**
   * @param runner - Runner that owns the ordered hooks.
   * @param options - AsterFlow `instance` and response services.
   */
  constructor(runner: HookRunner, options: HookRunnerOptions) {
    this.#runner = runner
    this.#instance = options.instance
    this.#isResponse = options.isResponse
    this.#createErrorResponse = options.createErrorResponse
  }

  /**
   * `beforeInitialize`: sequential.
   *
   * @param input - Event input.
   */
  beforeInitialize(input: HookInputMap['beforeInitialize']): Promise<void> {
    return this.#sequential('beforeInitialize', input)
  }

  /**
   * `afterInitialize`: sequential.
   *
   * @param input - Event input.
   */
  afterInitialize(input: HookInputMap['afterInitialize']): Promise<void> {
    return this.#sequential('afterInitialize', input)
  }

  /**
   * `beforeClose`: every hook runs, errors are collected.
   *
   * @param input - Event input.
   */
  beforeClose(input: HookInputMap['beforeClose']): Promise<void> {
    return this.#collected('beforeClose', input)
  }

  /**
   * `onClose`: every hook runs, errors are collected.
   *
   * @param input - Event input.
   */
  onClose(input: HookInputMap['onClose']): Promise<void> {
    return this.#collected('onClose', input)
  }

  /**
   * `onResponse`: sequential.
   *
   * @param input - Request input.
   */
  onResponse(input: HookInputMap['onResponse']): Promise<void> {
    return this.#sequential('onResponse', input)
  }

  /**
   * Short-circuit strategy (`onRequest`): the first returned response stops the chain.
   *
   * @param input - Request input.
   * @returns The short-circuit response, or `undefined`.
   */
  onRequest(input: HookInputMap['onRequest']): Promise<AsterResponse | undefined> {
    const hooks = this.#runner.hooks('onRequest')
    if (hooks.length === 0) return RESOLVED
    try {
      return this.#shortCircuit(hooks, input, 0)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  /**
   * Pipeline strategy (`onSend`): a returned response replaces the current one; a
   * hook that throws (sync or async) is logged and the response becomes the standard 500.
   *
   * @param input - Request input (`response` is the one about to be sent).
   * @returns The response that must be sent.
   */
  onSend(input: HookInputMap['onSend']): Promise<AsterResponse> {
    const hooks = this.#runner.hooks('onSend')
    if (hooks.length === 0) return Promise.resolve(input.response)
    try {
      return this.#pipeline(hooks, input, 0, input.response)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  /**
   * Settled strategy (`onFinal`): a hook that throws (sync or async) is logged and the next ones still run.
   *
   * @param input - Final input (response actually sent and the send error, if any).
   */
  onFinal(input: HookInputMap['onFinal']): Promise<void> {
    const hooks = this.#runner.hooks('onFinal')
    return hooks.length === 0 ? RESOLVED : this.#settled(hooks, input)
  }

  /**
   * Loop of `onRequest`: synchronous until a hook returns a thenable.
   *
   * @param hooks - Ordered `onRequest` hooks.
   * @param input - Request input.
   * @param start - Index of the first hook to run.
   * @returns The short-circuit response, or `undefined`.
   * @throws What a sync hook threw.
   */
  #shortCircuit(hooks: readonly RunnableHook<'onRequest'>[], input: HookInputMap['onRequest'], start: number): Promise<AsterResponse | undefined> {
    for (let index = start; index < hooks.length; index++) {
      const returned = hooks[index]!.invoke(this.#instance, input)
      if (isThenable(returned)) return this.#shortCircuitAfter(returned, hooks, input, index + 1)
      if (this.#isResponse(returned)) return Promise.resolve(returned)
    }
    return RESOLVED
  }

  /**
   * Awaits a pending `onRequest` hook and goes on with the next ones.
   *
   * @param pending - What the hook returned.
   * @param hooks - Ordered `onRequest` hooks.
   * @param input - Request input.
   * @param next - Index of the hook after the pending one.
   * @returns The short-circuit response, or `undefined`.
   */
  async #shortCircuitAfter(pending: PromiseLike<AsterResponse | void>, hooks: readonly RunnableHook<'onRequest'>[], input: HookInputMap['onRequest'], next: number): Promise<AsterResponse | undefined> {
    const result = await pending
    if (this.#isResponse(result)) return result
    return next === hooks.length ? undefined : await this.#shortCircuit(hooks, input, next)
  }

  /**
   * Loop of `onSend`: synchronous until a hook returns a thenable.
   *
   * @param hooks - Ordered `onSend` hooks.
   * @param input - Request input.
   * @param start - Index of the first hook to run.
   * @param response - Response produced so far.
   * @returns The response that must be sent.
   */
  #pipeline(hooks: readonly RunnableHook<'onSend'>[], input: HookInputMap['onSend'], start: number, response: AsterResponse): Promise<AsterResponse> {
    let current = response
    for (let index = start; index < hooks.length; index++) {
      const hook = hooks[index]!
      try {
        // The input is only copied once a hook replaced the response.
        const returned = hook.invoke(this.#instance, current === input.response ? input : { ...input, response: current })
        if (isThenable(returned)) return this.#pipelineAfter(returned, hooks, input, index, current)
        if (this.#isResponse(returned)) current = returned
      } catch (error) {
        current = this.#sendFailure(hook, input, error)
      }
    }
    return Promise.resolve(current)
  }

  /**
   * Awaits a pending `onSend` hook and goes on with the next ones.
   *
   * @param pending - What the hook returned.
   * @param hooks - Ordered `onSend` hooks.
   * @param input - Request input.
   * @param index - Index of the pending hook.
   * @param response - Response the pending hook received.
   * @returns The response that must be sent.
   */
  async #pipelineAfter(pending: PromiseLike<AsterResponse | void>, hooks: readonly RunnableHook<'onSend'>[], input: HookInputMap['onSend'], index: number, response: AsterResponse): Promise<AsterResponse> {
    let current = response
    try {
      const result = await pending
      if (this.#isResponse(result)) current = result
    } catch (error) {
      current = this.#sendFailure(hooks[index]!, input, error)
    }
    return index + 1 === hooks.length ? current : await this.#pipeline(hooks, input, index + 1, current)
  }

  /**
   * Logs an `onSend` hook failure.
   *
   * @param hook - Hook that threw or rejected.
   * @param input - Request input.
   * @param error - The failure.
   * @returns The standard 500 that replaces the response.
   */
  #sendFailure(hook: RunnableHook<'onSend'>, input: HookInputMap['onSend'], error: unknown): AsterResponse {
    hook.owner.logger.error('onSend hook failed', error, HookStrategies.#describe(input.request))
    return this.#createErrorResponse(error)
  }

  /**
   * Loop of `onFinal`.
   *
   * @param hooks - Ordered `onFinal` hooks (non-empty).
   * @param input - Final input.
   */
  async #settled(hooks: readonly RunnableHook<'onFinal'>[], input: HookInputMap['onFinal']): Promise<void> {
    for (const hook of hooks) {
      try {
        const returned = hook.invoke(this.#instance, input)
        if (isThenable(returned)) await returned
      } catch (error) {
        hook.owner.logger.error('onFinal hook failed', error, HookStrategies.#describe(input.request))
      }
    }
  }

  /**
   * Sequential strategy: each hook run in order (awaited only when it returns a
   * thenable); the first error propagates as a rejection.
   *
   * @param event - Initialization event or `onResponse`.
   * @param input - Event input.
   */
  #sequential<E extends 'beforeInitialize' | 'afterInitialize' | 'onResponse'>(event: E, input: HookInputMap[E]): Promise<void> {
    const hooks = this.#runner.hooks(event)
    return hooks.length === 0 ? RESOLVED : this.#inOrder(hooks, input)
  }

  /**
   * Loop of the sequential strategy.
   *
   * @param hooks - Ordered hooks (non-empty).
   * @param input - Event input.
   */
  async #inOrder<E extends HookEvent>(hooks: readonly RunnableHook<E>[], input: HookInputMap[E]): Promise<void> {
    for (const hook of hooks) {
      const returned = hook.invoke(this.#instance, input)
      if (isThenable(returned)) await returned
    }
  }

  /**
   * Strategy of the close events: a plugin that fails to clean up must not keep the others
   * from releasing their resources, so every hook runs before the error propagates.
   *
   * @param event - Close event.
   * @param input - Event input.
   * @throws The error, or an `AggregateError` when several hooks failed.
   */
  async #collected<E extends 'beforeClose' | 'onClose'>(event: E, input: HookInputMap[E]): Promise<void> {
    const errors: unknown[] = []
    for (const hook of this.#runner.hooks(event)) {
      try {
        await hook.invoke(this.#instance, input)
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, `${errors.length} ${event} hooks failed`)
  }

  /**
   * @param request - The request being handled.
   * @returns Log details of the request.
   */
  static #describe(request: AnyAsterRequest): Record<string, string> {
    return { Method: request.getMethod(), Path: request.getPathname() }
  }
}
