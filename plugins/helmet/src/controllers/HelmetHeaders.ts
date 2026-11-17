import type { HelmetHeaderTuple, HelmetOptions, ReferrerPolicyToken } from '../types/helmet'
import { ContentSecurityPolicy } from './ContentSecurityPolicy'
import { HelmetValidation } from './HelmetValidation'

/** 1 ano: mínimo do hstspreload.org e default do helmet. */
const ONE_YEAR = 31536000
const REFERRER_TOKENS: readonly ReferrerPolicyToken[] = [
  'no-referrer', 'no-referrer-when-downgrade', 'same-origin', 'origin', 'strict-origin',
  'origin-when-cross-origin', 'strict-origin-when-cross-origin', 'unsafe-url', ''
]
/** `sf-key` (RFC 9651 §3.2). */
const FEATURE_NAME = /^[a-z*][a-z0-9_.*-]*$/
/** Conteúdo permitido num sf-string sem escape (ASCII visível, sem `"` e `\`); o URL aceita `"` no host. */
const SF_STRING = /^[\x21\x23-\x5b\x5d-\x7e]+$/
/**
 * Itens da allowlist do Permissions-Policy emitidos como token (sem aspas). `src`
 * só existe no atributo `allow` de um iframe, não no cabeçalho (Permissions Policy §5.2).
 */
const ALLOW_TOKENS = new Set(['self', '*'])

/**
 * Compiladores dos cabeçalhos (exceto a CSP, ver `ContentSecurityPolicy`).
 * Cada um valida a opção e devolve o par `[nome, valor]` pronto, ou `null`
 * quando o cabeçalho está desligado. `undefined` = default do helmet v8.
 */
export class HelmetHeaders {
  /**
   * Cabeçalhos enviados com a config padrão (helmet v8, `helmet/index.ts`);
   * `X-Powered-By` é removido. A CSP vem de `ContentSecurityPolicy` (fonte única).
   */
  static readonly DEFAULTS = Object.freeze({
    'Content-Security-Policy': new ContentSecurityPolicy().value(),
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Origin-Agent-Cluster': '?1',
    'Referrer-Policy': 'no-referrer',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'X-DNS-Prefetch-Control': 'off',
    'X-Download-Options': 'noopen',
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Permitted-Cross-Domain-Policies': 'none',
    'X-XSS-Protection': '0'
  } as const satisfies Record<string, string>)

  /**
   * RFC 6797. `preload` exige `maxAge >= 31536000` e `includeSubDomains` (hstspreload.org).
   * Sai em toda resposta, como no helmet v8; o RFC 6797 §7.2 diz que um host HSTS
   * não deve enviá-lo em HTTP sem TLS, e os navegadores o ignoram lá (§8.1).
   * `maxAge` precisa caber em `delta-seconds = 1*DIGIT` (§6.1.1): `1e21` viraria
   * `max-age=1e+21` e o navegador descartaria o cabeçalho inteiro.
   */
  static strictTransportSecurity(option?: HelmetOptions['strictTransportSecurity']): HelmetHeaderTuple | null {
    const path = 'strictTransportSecurity'
    const options = HelmetValidation.section(path, option)
    if (!options) return null
    HelmetValidation.keys(path, options, ['maxAge', 'includeSubDomains', 'preload'], { maxage: 'maxAge', includeSubdomains: 'includeSubDomains' })
    const raw = options.maxAge ?? ONE_YEAR
    const maxAge = typeof raw === 'number' ? Math.floor(raw) : Number.NaN
    if (!Number.isSafeInteger(maxAge) || maxAge < 0) {
      throw new TypeError(`helmet: ${path}.maxAge must be a number of seconds between 0 and ${Number.MAX_SAFE_INTEGER}, got ${HelmetValidation.show(raw)}. Please choose a positive integer`)
    }
    const includeSubDomains = HelmetValidation.flag(`${path}.includeSubDomains`, options.includeSubDomains, true)
    const preload = HelmetValidation.flag(`${path}.preload`, options.preload, false)
    if (preload && (maxAge < ONE_YEAR || !includeSubDomains)) {
      throw new TypeError(`helmet: ${path}.preload requires maxAge >= ${ONE_YEAR} and includeSubDomains (https://hstspreload.org)`)
    }
    let value = `max-age=${maxAge}`
    if (includeSubDomains) value += '; includeSubDomains'
    if (preload) value += '; preload'
    return ['Strict-Transport-Security', value]
  }

  static xContentTypeOptions(option?: boolean): HelmetHeaderTuple | null {
    return HelmetHeaders.#toggle('xContentTypeOptions', option, ['X-Content-Type-Options', 'nosniff'])
  }

  /** RFC 7034: só `DENY`/`SAMEORIGIN`; `ALLOW-FROM` não é suportado (use `frame-ancestors`). */
  static xFrameOptions(option?: HelmetOptions['xFrameOptions']): HelmetHeaderTuple | null {
    const path = 'xFrameOptions'
    const options = HelmetValidation.section(path, option)
    if (!options) return null
    HelmetValidation.keys(path, options, ['action'])
    const action = typeof options.action === 'string' ? options.action.toLowerCase() : options.action
    if (action === 'allow-from') {
      throw new TypeError(`helmet: ${path}.action "ALLOW-FROM" is unsupported by browsers; use the Content-Security-Policy frame-ancestors directive instead`)
    }
    return ['X-Frame-Options', HelmetValidation.oneOf(`${path}.action`, action, ['deny', 'sameorigin'], 'sameorigin').toUpperCase()]
  }

  /**
   * Uma lista vira fallback (`a,b`): o navegador usa o último token que conhece.
   * `''` (string vazia) só vale sozinho; numa lista daria um valor malformado (`,no-referrer`).
   */
  static referrerPolicy(option?: HelmetOptions['referrerPolicy']): HelmetHeaderTuple | null {
    const path = 'referrerPolicy'
    const options = HelmetValidation.section(path, option)
    if (!options) return null
    HelmetValidation.keys(path, options, ['policy'])
    const raw = options.policy ?? 'no-referrer'
    const tokens: unknown[] = Array.isArray(raw) ? raw : [raw]
    if (tokens.length === 0) throw new TypeError(`helmet: ${path}.policy must not be an empty list`)
    if (tokens.length > 1 && tokens.includes('')) throw new TypeError(`helmet: ${path}.policy can only be "" on its own, not inside a list`)
    const seen = new Set<string>()
    for (const token of tokens) {
      const valid = HelmetValidation.oneOf(`${path}.policy`, token, REFERRER_TOKENS, 'no-referrer')
      if (seen.has(valid)) throw new TypeError(`helmet: ${path}.policy has "${valid}" more than once`)
      seen.add(valid)
    }
    return ['Referrer-Policy', [...seen].join(',')]
  }

  static crossOriginOpenerPolicy(option?: HelmetOptions['crossOriginOpenerPolicy']): HelmetHeaderTuple | null {
    return HelmetHeaders.#policy('crossOriginOpenerPolicy', 'Cross-Origin-Opener-Policy', option,
      ['same-origin', 'same-origin-allow-popups', 'noopener-allow-popups', 'unsafe-none'], 'same-origin')
  }

  /** Só afeta carregamentos `no-cors`: não interfere no CORS. */
  static crossOriginResourcePolicy(option?: HelmetOptions['crossOriginResourcePolicy']): HelmetHeaderTuple | null {
    return HelmetHeaders.#policy('crossOriginResourcePolicy', 'Cross-Origin-Resource-Policy', option, ['same-origin', 'same-site', 'cross-origin'], 'same-origin')
  }

  /** Desligado por padrão (como no helmet v8); `true` = `require-corp`. */
  static crossOriginEmbedderPolicy(option?: HelmetOptions['crossOriginEmbedderPolicy']): HelmetHeaderTuple | null {
    if (option === undefined) return null
    return HelmetHeaders.#policy('crossOriginEmbedderPolicy', 'Cross-Origin-Embedder-Policy', option, ['require-corp', 'credentialless', 'unsafe-none'], 'require-corp')
  }

  static originAgentCluster(option?: boolean): HelmetHeaderTuple | null {
    return HelmetHeaders.#toggle('originAgentCluster', option, ['Origin-Agent-Cluster', '?1'])
  }

  static xDnsPrefetchControl(option?: HelmetOptions['xDnsPrefetchControl']): HelmetHeaderTuple | null {
    const path = 'xDnsPrefetchControl'
    const options = HelmetValidation.section(path, option)
    if (!options) return null
    HelmetValidation.keys(path, options, ['allow'])
    return ['X-DNS-Prefetch-Control', HelmetValidation.flag(`${path}.allow`, options.allow, false) ? 'on' : 'off']
  }

  static xDownloadOptions(option?: boolean): HelmetHeaderTuple | null {
    return HelmetHeaders.#toggle('xDownloadOptions', option, ['X-Download-Options', 'noopen'])
  }

  static xPermittedCrossDomainPolicies(option?: HelmetOptions['xPermittedCrossDomainPolicies']): HelmetHeaderTuple | null {
    const path = 'xPermittedCrossDomainPolicies'
    const options = HelmetValidation.section(path, option)
    if (!options) return null
    HelmetValidation.keys(path, options, ['permittedPolicies'])
    return ['X-Permitted-Cross-Domain-Policies',
      HelmetValidation.oneOf(`${path}.permittedPolicies`, options.permittedPolicies, ['none', 'master-only', 'by-content-type', 'all'], 'none')]
  }

  /** Desabilita o auditor XSS legado (OWASP): `0`. */
  static xXssProtection(option?: boolean): HelmetHeaderTuple | null {
    return HelmetHeaders.#toggle('xXssProtection', option, ['X-XSS-Protection', '0'])
  }

  /**
   * Dicionário Structured Field (RFC 9651): `camera=(), geolocation=(self "https://a.test"), fullscreen=*`.
   * Desligado por padrão; um objeto vazio também não envia nada.
   */
  static permissionsPolicy(option?: HelmetOptions['permissionsPolicy']): HelmetHeaderTuple | null {
    if (option === undefined || option === false) return null
    const features = HelmetValidation.options('permissionsPolicy', option)
    const members = Object.entries(features).map(([feature, allow]) => {
      if (!FEATURE_NAME.test(feature)) throw new TypeError(`helmet: permissionsPolicy has an invalid feature name ${JSON.stringify(feature)}`)
      return `${feature}=${HelmetHeaders.#allowlist(feature, allow)}`
    })
    return members.length === 0 ? null : ['Permissions-Policy', members.join(', ')]
  }

  static #allowlist(feature: string, allow: unknown): string {
    if (allow === true || allow === '*') return '*'
    if (allow === false) return '()'
    if (!Array.isArray(allow)) throw new TypeError(`helmet: permissionsPolicy.${feature} must be a list, "*" or a boolean`)
    const items = allow.map((item: unknown) => {
      if (typeof item === 'string' && ALLOW_TOKENS.has(item)) return item
      if (typeof item !== 'string' || !SF_STRING.test(item) || HelmetHeaders.#origin(item) !== item) {
        throw new TypeError(`helmet: permissionsPolicy.${feature} has ${HelmetValidation.show(item)}, which is not "self", "*" or a serialized http(s) origin (http[s]://host[:port])`)
      }
      return `"${item}"`
    })
    return `(${items.join(' ')})`
  }

  /** Origem serializada de uma URL http(s); allowlists só casam com origens de documentos (Permissions Policy §2.4). */
  static #origin(value: string): string | undefined {
    try {
      const url = new URL(value)
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : undefined
    } catch {
      return undefined
    }
  }

  static #toggle(path: string, option: unknown, header: HelmetHeaderTuple): HelmetHeaderTuple | null {
    return HelmetValidation.flag(path, option, true) ? header : null
  }

  static #policy(path: string, name: string, option: unknown, allowed: readonly string[], fallback: string): HelmetHeaderTuple | null {
    const options = HelmetValidation.section(path, option)
    if (!options) return null
    HelmetValidation.keys(path, options, ['policy'])
    return [name, HelmetValidation.oneOf(`${path}.policy`, options.policy, allowed, fallback)]
  }
}
