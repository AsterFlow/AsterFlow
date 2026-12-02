import { mergeDefined } from '@asterflow/plugin'
import type { HttpProxyConfig, ProxyLogger, ProxyTarget } from '../types/proxy'
import type { ProxyMatch, ProxyRouterEntry } from '../types/proxyRouter'
import { HttpProxy } from './HttpProxy'
import { ProxyValidation } from './ProxyValidation'

/** Path that `URL` would rewrite: `.`/`..` segments (raw or `%2e`) or `\\`. */
const NORMALIZE_CANDIDATE = new RegExp(`${HttpProxy.DOT_SEGMENT.source}|\\\\`, 'i')
/** Path that `canonicalPath` would change. */
const CANONICAL_CANDIDATE = /%[2-7][0-9a-f]|\/\/|.\/$/i

/**
 * Prefix -> `HttpProxy` map, built once per app (with the `defaults` already
 * applied). The longest prefix wins, only on a segment boundary.
 */
export class ProxyRouter {
  /** Map entries, from the longest prefix to the shortest. */
  readonly entries: ReadonlyArray<ProxyRouterEntry>
  /** There is a `/` prefix (matches everything). */
  private readonly catchAll: boolean
  private readonly routeProxies = new WeakMap<ProxyTarget, HttpProxy>()

  constructor(readonly config: HttpProxyConfig, readonly logger?: ProxyLogger) {
    ProxyValidation.config(config)
    ProxyValidation.options('http-proxy: defaults', config.defaults ?? {}, 'defaults')
    this.entries = Object.entries(config.routes ?? {})
      .map(([prefix, value]) => {
        ProxyValidation.prefix(prefix)
        return {
          prefix: ProxyRouter.normalize(prefix),
          proxy: this.create(typeof value === 'string' ? { target: value } : value, `routes["${prefix}"]`)
        }
      })
      .sort((a, b) => b.prefix.length - a.prefix.length)
    this.catchAll = this.entries.some((entry) => entry.prefix === '/')
  }

  /**
   * Cheap test on the raw path (no query), before normalizing: `false` guarantees
   * that no prefix matches. Paths that normalization would change always pass
   * (`/x/../api` only reaches `/api` with `..`), and `match()` decides later.
   */
  mayMatch(path: string): boolean {
    if (this.entries.length === 0) return false
    if (this.catchAll || NORMALIZE_CANDIDATE.test(path)) return true
    return this.entries.some(({ prefix }) => path.startsWith(prefix) && (path.length === prefix.length || path[prefix.length] === '/'))
  }

  /** `normalizePath` only when the path has something to normalize (hot path). */
  static resolvePath(path: string): string {
    return NORMALIZE_CANDIDATE.test(path) || !path.startsWith('/') ? ProxyRouter.normalizePath(path) : path
  }

  /** `api/` -> `/api`; `/` stays `/`. */
  static normalize(prefix: string): string {
    const withSlash = prefix.startsWith('/') ? prefix : `/${prefix}`
    const trimmed = withSlash.replace(/\/+$/, '')
    return trimmed === '' ? '/' : trimmed
  }

  /**
   * Resolves `.`/`..` segments (including `%2e`) as the upstream would, before
   * matching the prefix: `/api/../internal` becomes `/internal`. The fixed origin
   * keeps `//host` from being read as an authority.
   */
  static normalizePath(pathname: string): string {
    return new URL(`http://proxy.invalid${pathname.startsWith('/') ? '' : '/'}${pathname}`).pathname
  }

  /**
   * Spelling of `pathname` (already resolved by `resolvePath`) that most upstreams treat as the
   * same resource: ASCII escapes decoded, `//` collapsed and no trailing slash. Only used to
   * look for guards: the upstream gets the original path.
   */
  static canonicalPath(pathname: string): string {
    if (!CANONICAL_CANDIDATE.test(pathname)) return pathname
    // `?`, `#` and `%` stay encoded: decoded, they would change where the path ends or what is encoded.
    const decoded = pathname.replace(/%[2-7][0-9a-f]/gi, (escape) => {
      const char = decodeURIComponent(escape)
      return '?#%'.includes(char) ? escape : char
    })
    // A decoded `%2F` may reveal new dot segments.
    const collapsed = ProxyRouter.normalizePath(decoded.replace(/\/{2,}/g, '/')).replace(/\/{2,}/g, '/')
    return collapsed.length > 1 && collapsed.endsWith('/') ? collapsed.slice(0, -1) : collapsed
  }

  /**
   * `HttpProxy` with the `defaults` applied (an `undefined` option keeps the default).
   *
   * @param where - Place of the options in the error messages.
   * @throws When an option, a fixed target or a rewrite regex is invalid.
   */
  create(options: ProxyTarget, where = 'target'): HttpProxy {
    ProxyValidation.options(`http-proxy: ${where}`, options, 'target')
    try {
      return new HttpProxy(mergeDefined<ProxyTarget>({ ...this.config.defaults, target: options.target }, options), this.logger)
    } catch (cause) {
      throw new Error(`http-proxy: ${where}: ${(cause as Error).message}`, { cause: (cause as Error).cause ?? cause })
    }
  }

  /** `HttpProxy` of a `.proxy()` route, created once per extension object. */
  forRoute(options: ProxyTarget, path?: string): HttpProxy {
    let proxy = this.routeProxies.get(options)
    if (!proxy) this.routeProxies.set(options, proxy = this.create(options, path === undefined ? undefined : `.proxy() of route "${path}"`))
    return proxy
  }

  /** `pathname` already normalized (`normalizePath`) and without a query. */
  match(pathname: string): ProxyMatch | undefined {
    for (const { prefix, proxy } of this.entries) {
      if (prefix !== '/' && pathname !== prefix && !pathname.startsWith(`${prefix}/`)) continue
      if (prefix === '/' || !proxy.stripPrefix) return { prefix, proxy, rest: pathname }
      return { prefix, proxy, rest: pathname.slice(prefix.length), stripped: prefix }
    }
    return undefined
  }
}
