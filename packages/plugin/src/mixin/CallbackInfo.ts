/**
 * State of a call intercepted by `inject` (the equivalent of Sponge Mixin's
 * `CallbackInfo`/`CallbackInfoReturnable`).
 *
 * - `before`: may change `args` or cancel with `cancel(value)` (the original does not run).
 * - `after`: reads/replaces `returnValue`.
 *
 * @typeParam Args - Arguments of the intercepted method.
 * @typeParam Result - Awaited return type of the intercepted method.
 */
export class CallbackInfo<Args extends unknown[] = unknown[], Result = unknown> {
  #cancelled = false

  /**
   * @param target - Instance the method was called on.
   * @param method - Name of the intercepted method.
   * @param args - Arguments (mutable in `before`).
   * @param returnValue - Return value (set in `after` or through `cancel`).
   */
  constructor(
    /** Instance the method was called on. */
    readonly target: object,
    /** Name of the intercepted method. */
    readonly method: string,
    /** Arguments (mutable in `before`). */
    public args: Args,
    /** Return value (set in `after` or through `cancel`). */
    public returnValue?: Result
  ) {}

  /** `true` after `cancel()`. */
  get cancelled(): boolean {
    return this.#cancelled
  }

  /**
   * Prevents the original (and the following `before` callbacks) from running.
   *
   * @param value - Becomes the return value of the call.
   */
  cancel(value?: Result): void {
    this.#cancelled = true
    this.returnValue = value
  }
}
