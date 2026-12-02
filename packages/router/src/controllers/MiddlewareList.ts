import type { AnyMiddleware } from '../types/middleware'
import type { UseInput } from '../types/method'
import { describe } from '../utils/describe'

/** Middlewares given to `.use()` or to a `use` option. Internal to the package. */
export class MiddlewareList {
  /**
   * Middlewares of a `use` option. A key that is present with `undefined` is refused, like
   * `.use(undefined)`: it is a guard that failed to load.
   *
   * @throws {TypeError} For a value that is not a middleware.
   */
  static option(where: string, options: { use?: UseInput }): AnyMiddleware[] {
    return 'use' in options ? MiddlewareList.of(where, [options.use as UseInput]) : []
  }

  /**
   * Flat list, checked where it is declared instead of on the first request.
   *
   * @param where - Start of the message, e.g. `Method.use(...)`.
   * @param inputs - Middlewares and arrays of middlewares.
   * @throws {TypeError} For a value that is not a middleware, with its position.
   */
  static of(where: string, inputs: readonly UseInput[]): AnyMiddleware[] {
    const list = inputs.flat() as AnyMiddleware[]
    for (const [index, middleware] of list.entries()) {
      // By structure: a middleware may come from another copy of this package.
      if (typeof middleware === 'object' && typeof middleware?.onRun === 'function') continue
      const hint = middleware === undefined ? ' (a circular import?)' : ''
      throw new TypeError(`${where}: the middleware at position ${index} is ${describe(middleware)}${hint}. Create it with \`new Middleware({ name, onRun })\``)
    }
    return list
  }
}
