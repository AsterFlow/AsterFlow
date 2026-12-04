import { Analyze } from 'url-ast'
import type { MatchUrl, RouteEntry } from '../types/routes'
import { stripQuery } from '../utils/path'

/**
 * Result of `app.routes.match()`: the matched route and its path params. The core handles
 * the request with this same object, so `request.url` is `match.url`.
 *
 * `url` and `params` are lazy: an invalid value (`/users/abc` for `:id.number`) only throws
 * an `ErrorLog` when the params are read. The core answers it with 400 `AST_ERROR`.
 *
 * @typeParam Entry - Matched route entry.
 * @typeParam Params - Shape of the path params.
 */
export class Match<
  Entry extends RouteEntry = RouteEntry,
  Params extends Record<string, unknown> = Record<string, unknown>
> {
  #url: MatchUrl | undefined = undefined

  /**
   * @param entry - Matched route entry.
   * @param target - Requested target (path, possibly with a query).
   * @param pathname - `target` without the query and the fragment, when already computed.
   */
  constructor(readonly entry: Entry, readonly target: string, readonly pathname: string = stripQuery(target)) {}

  /** `true` when the route path declares params or a query (`/s?page.number`): the target goes through its parser. */
  get templated(): boolean {
    return this.entry.url.ast.isDynamic || this.entry.path.includes('?')
  }

  /** The requested target, with the route parser applied when the route is `templated`. */
  get url(): MatchUrl {
    this.#url ??= this.templated ? new Analyze(this.target).setParser(this.entry.url) : new Analyze(this.target, { mode: 'url' })
    return this.#url
  }

  /**
   * Path params (`{}` on a static route).
   *
   * @throws {ErrorLog} When a value is missing or does not match its declared type.
   */
  get params(): Params {
    // `Params` is chosen by whoever knows the route path; url-ast cannot type the params of a `string`.
    return (this.entry.url.ast.isDynamic ? this.url.getParams() : {}) as Params
  }

  /**
   * Validates the path and the declared query now.
   *
   * @returns The path params.
   * @throws {ErrorLog} When a path or query value is missing or does not match its declared type.
   */
  parse(): Params {
    const params = this.params
    if (this.entry.path.includes('?')) this.url.getSearchParams()
    return params
  }
}
