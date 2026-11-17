import type { HelmetHeaderTuple, HelmetOptions, HelmetRouteOptions } from '../types/helmet'
import { ContentSecurityPolicy } from './ContentSecurityPolicy'
import { HelmetHeaders } from './HelmetHeaders'
import { HelmetValidation } from './HelmetValidation'

const OPTION_KEYS: readonly (keyof HelmetOptions)[] = [
  'contentSecurityPolicy', 'strictTransportSecurity', 'xContentTypeOptions', 'xFrameOptions', 'referrerPolicy',
  'crossOriginOpenerPolicy', 'crossOriginResourcePolicy', 'crossOriginEmbedderPolicy', 'originAgentCluster',
  'xDnsPrefetchControl', 'xDownloadOptions', 'xPermittedCrossDomainPolicies', 'permissionsPolicy', 'xPoweredBy', 'xXssProtection'
]

/** Nomes antigos do helmet (v4-v6) apontados para os atuais. */
const LEGACY_ALIASES: Readonly<Record<string, keyof HelmetOptions>> = {
  hsts: 'strictTransportSecurity',
  noSniff: 'xContentTypeOptions',
  frameguard: 'xFrameOptions',
  dnsPrefetchControl: 'xDnsPrefetchControl',
  ieNoOpen: 'xDownloadOptions',
  permittedCrossDomainPolicies: 'xPermittedCrossDomainPolicies',
  hidePoweredBy: 'xPoweredBy',
  xssFilter: 'xXssProtection'
}

interface CacheEntry {
  readonly policy: HelmetPolicy
  readonly routes: WeakMap<object, HelmetPolicy>
}

/**
 * Conjunto final de cabeçalhos de um app (ou de uma rota com `.helmet({...})`),
 * validado e pré-calculado uma vez. Por requisição, `apply()` só copia strings.
 *
 * Um override de rota substitui só as chaves que declara: um objeto troca as
 * opções daquele cabeçalho, `true` volta ao default do helmet, e as diretivas
 * da CSP são mescladas uma a uma sobre as do app (`null` remove uma).
 */
export class HelmetPolicy {
  static readonly #cache = new WeakMap<object, CacheEntry>()

  /** Cabeçalhos pré-calculados, exceto a CSP. */
  readonly headers: readonly HelmetHeaderTuple[]
  readonly csp: ContentSecurityPolicy | null
  readonly removePoweredBy: boolean
  readonly warnings: readonly string[]
  readonly #options: HelmetOptions

  /**
   * Política do app (sem `route`) ou da rota, em cache por objeto de opções.
   * `null` quando a rota passou `false`. Lança `TypeError` para opções inválidas.
   * O cache é pela identidade do objeto: trate as opções como imutáveis (mudá-las depois
   * devolve a política antiga), ou use `new HelmetPolicy(options)` para uma versão sem cache.
   */
  static for(app: HelmetOptions): HelmetPolicy
  static for(app: HelmetOptions, route: HelmetOptions): HelmetPolicy
  static for(app: HelmetOptions, route: HelmetRouteOptions | undefined): HelmetPolicy | null
  static for(app: HelmetOptions, route?: HelmetRouteOptions): HelmetPolicy | null {
    let entry = HelmetPolicy.#cache.get(app)
    if (!entry) {
      entry = { policy: new HelmetPolicy(app), routes: new WeakMap() }
      HelmetPolicy.#cache.set(app, entry)
    }
    if (route === undefined) return entry.policy
    if (route === false) return null
    let policy = entry.routes.get(route)
    if (!policy) {
      policy = new HelmetPolicy(route, entry.policy)
      entry.routes.set(route, policy)
    }
    return policy
  }

  /** @param base política do app sobre a qual `options` (de uma rota) é aplicada. */
  constructor(options: HelmetOptions = {}, base?: HelmetPolicy) {
    const where = base ? 'route options' : 'options'
    HelmetValidation.options(where, options)
    HelmetValidation.keys('', options, OPTION_KEYS, LEGACY_ALIASES)
    // Cópia rasa: as opções do usuário nunca são alteradas.
    const merged: HelmetOptions = { ...(base ? base.#options : {}), ...options }
    this.#options = merged

    this.csp = HelmetPolicy.#csp(options.contentSecurityPolicy, base)
    this.headers = Object.freeze([
      HelmetHeaders.crossOriginEmbedderPolicy(merged.crossOriginEmbedderPolicy),
      HelmetHeaders.crossOriginOpenerPolicy(merged.crossOriginOpenerPolicy),
      HelmetHeaders.crossOriginResourcePolicy(merged.crossOriginResourcePolicy),
      HelmetHeaders.originAgentCluster(merged.originAgentCluster),
      HelmetHeaders.referrerPolicy(merged.referrerPolicy),
      HelmetHeaders.strictTransportSecurity(merged.strictTransportSecurity),
      HelmetHeaders.xContentTypeOptions(merged.xContentTypeOptions),
      HelmetHeaders.xDnsPrefetchControl(merged.xDnsPrefetchControl),
      HelmetHeaders.xDownloadOptions(merged.xDownloadOptions),
      HelmetHeaders.xFrameOptions(merged.xFrameOptions),
      HelmetHeaders.xPermittedCrossDomainPolicies(merged.xPermittedCrossDomainPolicies),
      HelmetHeaders.xXssProtection(merged.xXssProtection),
      HelmetHeaders.permissionsPolicy(merged.permissionsPolicy)
    ].filter((header) => header !== null))
    this.removePoweredBy = HelmetValidation.flag('xPoweredBy', merged.xPoweredBy, true)
    this.warnings = this.csp?.warnings ?? []
  }

  /**
   * Grava os cabeçalhos em `headers`. Um cabeçalho já definido (pelo handler)
   * vence, como no helmet (que roda antes do handler). `nonce` entra na CSP
   * quando ela usa `ContentSecurityPolicy.NONCE`.
   */
  apply(headers: Headers, nonce?: string): void {
    for (const [name, value] of this.headers) {
      if (!headers.has(name)) headers.set(name, value)
    }
    if (this.csp && !headers.has(this.csp.headerName)) headers.set(this.csp.headerName, this.csp.value(nonce))
    if (this.removePoweredBy) headers.delete('X-Powered-By')
  }

  static #csp(option: HelmetOptions['contentSecurityPolicy'], base: HelmetPolicy | undefined): ContentSecurityPolicy | null {
    if (option === undefined && base) return base.csp
    const options = HelmetValidation.section('contentSecurityPolicy', option)
    if (!options) return null
    // `true` = defaults do helmet; um objeto numa rota mescla sobre a CSP do app.
    return new ContentSecurityPolicy(options, option === true ? undefined : base?.csp ?? undefined)
  }
}
