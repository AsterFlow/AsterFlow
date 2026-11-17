import type { HttpProxyConfig, ProxyLogger, ProxyTarget } from '../types/proxy'
import { HttpProxy } from './HttpProxy'

/** Caminho que o `URL` reescreveria: segmentos `.`/`..` (crus ou `%2e`) ou `\\`. */
const NORMALIZE_CANDIDATE = new RegExp(`${HttpProxy.DOT_SEGMENT.source}|\\\\`, 'i')

export interface ProxyMatch {
  /** Prefixo casado no mapa. */
  prefix: string
  proxy: HttpProxy
  /** Path enviado ao upstream (sem query): sem o prefixo, salvo `stripPrefix: false`. */
  rest: string
  /** Prefixo removido do path (ausente quando nada foi removido). */
  stripped?: string
}

/**
 * Mapa prefixo -> `HttpProxy`, montado uma vez por app (com os `defaults` já
 * aplicados). O prefixo mais longo vence, só em limite de segmento.
 */
export class ProxyRouter {
  readonly entries: ReadonlyArray<{ prefix: string, proxy: HttpProxy }>
  /** Há um prefixo `/` (casa tudo). */
  private readonly catchAll: boolean
  private readonly routeProxies = new WeakMap<ProxyTarget, HttpProxy>()

  constructor(readonly config: HttpProxyConfig, readonly logger?: ProxyLogger) {
    this.entries = Object.entries(config.routes ?? {})
      .map(([prefix, value]) => ({
        prefix: ProxyRouter.normalize(prefix),
        proxy: this.create(typeof value === 'string' ? { target: value } : value)
      }))
      .sort((a, b) => b.prefix.length - a.prefix.length)
    this.catchAll = this.entries.some((entry) => entry.prefix === '/')
  }

  /**
   * Teste barato no path cru (sem query), antes de normalizar: `false` garante
   * que nenhum prefixo casa. Paths que a normalização mudaria passam sempre
   * (`/x/../api` só chega a `/api` com `..`), e `match()` decide depois.
   */
  mayMatch(path: string): boolean {
    if (this.entries.length === 0) return false
    if (this.catchAll || NORMALIZE_CANDIDATE.test(path)) return true
    return this.entries.some(({ prefix }) => path.startsWith(prefix) && (path.length === prefix.length || path[prefix.length] === '/'))
  }

  /** `normalizePath` só quando o path tem algo a normalizar (caminho quente). */
  static resolvePath(path: string): string {
    return NORMALIZE_CANDIDATE.test(path) || !path.startsWith('/') ? ProxyRouter.normalizePath(path) : path
  }

  /** `api/` -> `/api`; `/` continua `/`. */
  static normalize(prefix: string): string {
    const withSlash = prefix.startsWith('/') ? prefix : `/${prefix}`
    const trimmed = withSlash.replace(/\/+$/, '')
    return trimmed === '' ? '/' : trimmed
  }

  /**
   * Resolve segmentos `.`/`..` (inclusive `%2e`) como o upstream faria, antes
   * de casar o prefixo: `/api/../internal` vira `/internal`. A origem fixa
   * impede que `//host` seja lido como autoridade.
   */
  static normalizePath(pathname: string): string {
    return new URL(`http://proxy.invalid${pathname.startsWith('/') ? '' : '/'}${pathname}`).pathname
  }

  /** `HttpProxy` com os `defaults` aplicados; alvo fixo ou regex inválidos lançam. */
  create(options: ProxyTarget): HttpProxy {
    return new HttpProxy({ ...this.config.defaults, ...options }, this.logger)
  }

  /** `HttpProxy` de uma rota `.proxy()`, criado uma vez por objeto de extensão. */
  forRoute(options: ProxyTarget): HttpProxy {
    let proxy = this.routeProxies.get(options)
    if (!proxy) this.routeProxies.set(options, proxy = this.create(options))
    return proxy
  }

  /** `pathname` já normalizado (`normalizePath`) e sem query. */
  match(pathname: string): ProxyMatch | undefined {
    for (const { prefix, proxy } of this.entries) {
      if (prefix !== '/' && pathname !== prefix && !pathname.startsWith(`${prefix}/`)) continue
      if (prefix === '/' || !proxy.stripPrefix) return { prefix, proxy, rest: pathname }
      return { prefix, proxy, rest: pathname.slice(prefix.length), stripped: prefix }
    }
    return undefined
  }
}
