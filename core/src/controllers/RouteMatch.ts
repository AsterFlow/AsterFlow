import type { Method, MethodProps } from '@asterflow/router'
import { Analyze, ErrorLog, type AnalyzeInstance } from 'url-ast'
import type { RouteEntry } from '../types/routes'

/**
 * `Analyze` of a requested target: with the route parser applied (dynamic
 * routes) or without one (static routes).
 */
export type RouteMatchUrl = Analyze<string> | AnalyzeInstance<string, Analyze<string>>

/** `?` char code. */
const QUESTION_MARK = 0x3F
/** `#` char code. */
const HASH = 0x23

/** Runtime result of `RouteMatchUrl.getParams()`. */
type RouteMatchRawParams = ReturnType<RouteMatchUrl['getParams']>

/**
 * Result of `app.matchRoute()`: the matched route and the path params,
 * extracted the way `handleRequest` does (`url.setParser(entry.url)`).
 * `handleRequest` uses this same object: `request.url` comes from `match.url`.
 *
 * `url` and `params` are lazy: an invalid dynamic value (e.g. `/users/abc`
 * for `:id.number`) only throws when they are read, as an `ErrorLog`. The core
 * answers 400 `AST_ERROR`.
 *
 * @typeParam Entry - Matched route entry.
 * @typeParam Params - Shape of the path params.
 */
export class RouteMatch<
  Entry extends RouteEntry<string, Method<MethodProps>> = RouteEntry<string, Method<MethodProps>>,
  Params extends Record<string, unknown> = Record<string, unknown>
> {
  /** The matched route entry. */
  readonly entry: Entry
  /** Only the path, without `?query` or `#fragment` (what was matched). */
  readonly pathname: string
  /** The raw target received by `matchRoute()` (may carry a `?query`). */
  readonly target: string
  #url: RouteMatchUrl | undefined = undefined

  /**
   * @param entry - Matched route entry.
   * @param target - Requested target (path, possibly with a query).
   * @param pathname - `RouteMatch.stripQuery(target)` when the caller already
   * computed it (`matchRoute()` does); derived from `target` when omitted.
   */
  constructor(entry: Entry, target: string, pathname: string = RouteMatch.stripQuery(target)) {
    this.entry = entry
    this.target = target
    this.pathname = pathname
  }

  /**
   * Scans for the first `?` or `#` with `charCodeAt` (no RegExp on the hot path).
   *
   * @param target - Request target.
   * @returns `target` without `?query` and `#fragment` (the same string when it has neither).
   */
  static stripQuery(target: string): string {
    for (let index = 0; index < target.length; index++) {
      const code = target.charCodeAt(index)
      if (code === QUESTION_MARK || code === HASH) return target.slice(0, index)
    }
    return target
  }

  /** The registered `Method` (`entry.route`). */
  get route(): Entry['route'] {
    return this.entry.route
  }

  /** `true` when the route path has params. */
  get isDynamic(): boolean {
    return this.entry.url.ast.isDynamic
  }

  /** `true` when the route path declares params or a query (`/s?page.number`): the target goes through its parser. */
  get isTemplated(): boolean {
    return this.isDynamic || this.entry.path.includes('?')
  }

  /**
   * `Analyze` of the requested target (with the query), with the route parser
   * applied when the route declares params or a query. Never throws; `url.getParams()` may.
   */
  get url(): RouteMatchUrl {
    const url = this.#url ?? (this.isTemplated ? new Analyze(this.target).setParser(this.entry.url) : new Analyze(this.target, { mode: 'url' }))
    this.#url = url
    return url
  }

  /**
   * Path params (`{}` on a static route).
   *
   * @throws {ErrorLog} When a value is missing or does not match its declared type.
   */
  get params(): Params {
    if (!this.isDynamic) return RouteMatch.#asParams<Params>({})
    return RouteMatch.#asParams<Params>(this.url.getParams())
  }

  /**
   * Parses the path and the declared query NOW and returns the path params: the
   * explicit way to validate the route.
   *
   * @returns The path params.
   * @throws {ErrorLog} When a path or query value is missing or does not match its declared type.
   */
  parse(): Params {
    const params = this.params
    if (this.entry.path.includes('?')) this.url.getSearchParams()
    return params
  }

  /**
   * Like `params`, without throwing.
   *
   * @returns `{ ok: true, params }` or `{ ok: false, error }` (`error` is an
   * `ErrorLog` for path type failures).
   */
  tryParams(): { ok: true, params: Params } | { ok: false, error: ErrorLog } {
    try {
      return { ok: true, params: this.params }
    } catch (err) {
      return { ok: false, error: err instanceof ErrorLog ? err : new ErrorLog('E_PARAMS', String(err instanceof Error ? err.message : err), 0, 0) }
    }
  }

  /**
   * Types the runtime params as `Params`.
   *
   * A route parser always yields a record keyed by the param names; `Params`
   * is the shape chosen by whoever built this match (the route path type).
   * The url-parser only types the params of a `string` template loosely, so
   * this cast is the single place where that contract is asserted.
   *
   * @typeParam Params - Shape of the path params.
   * @param value - Runtime result of `getParams()` (or `{}` for static routes).
   * @returns `value` typed as `Params`.
   */
  static #asParams<Params extends Record<string, unknown>>(value: RouteMatchRawParams | Record<never, never>): Params {
    return value as Params
  }
}
