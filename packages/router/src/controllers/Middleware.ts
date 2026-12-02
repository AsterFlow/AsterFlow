import type { Responders } from '@asterflow/response'
import type { AnyShortCircuit, MiddlewareOptions } from '../types/middleware'
import { describe } from '../utils/describe'

/**
 * Step that runs before the handler of a route. `onRun` returns `next(params)` to continue or
 * a response to stop.
 */
export class Middleware<
  Responder extends Responders = Responders,
  const Name extends string = string,
  const Parameters extends Record<string, unknown> = Record<string, unknown>,
  /** Union of the `onRun` short-circuit responses (e.g. `response.unauthorized({...})`), each with its exact status/body. */
  Result extends AnyShortCircuit<Responder> = AnyShortCircuit<Responder>,
> {
  readonly name: Name
  readonly onRun: MiddlewareOptions<Responder, Name, Parameters, Result>['onRun']

  /** @throws {TypeError} Without an `onRun` function. */
  constructor(options: MiddlewareOptions<Responder, Name, Parameters, Result>) {
    const { name, onRun } = options ?? {}
    if (typeof onRun !== 'function') {
      throw new TypeError(`new Middleware({ name, onRun }): \`onRun\` must be a function, got ${describe(onRun)}${name ? ` (middleware "${name}")` : ''}`)
    }
    this.name = name
    this.onRun = onRun
  }
}
