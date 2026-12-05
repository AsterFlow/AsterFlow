import type { UseInput } from '../types/method'
import type { AnyMiddleware } from '../types/middleware'
import { describe } from './describe'

/**
 * Flat list of middlewares, checked where it is declared instead of on the first request.
 * A `use` key present with `undefined` is refused too: it is a guard that failed to load.
 *
 * @param where - Start of the message, e.g. `Method.use(...)`.
 * @param inputs - Middlewares and arrays of middlewares.
 * @throws {TypeError} For a value that is not a middleware, with its position.
 */
export function middlewares(where: string, inputs: readonly UseInput[]): AnyMiddleware[] {
  const list = inputs.flat() as AnyMiddleware[]
  for (const [index, middleware] of list.entries()) {
    // By structure: a middleware may come from another copy of this package.
    if (typeof middleware === 'object' && typeof middleware?.onRun === 'function') continue
    const hint = middleware === undefined ? ' (a circular import?)' : ''
    throw new TypeError(`${where}: the middleware at position ${index} is ${describe(middleware)}${hint}. Create it with \`new Middleware({ name, onRun })\``)
  }
  return list
}
