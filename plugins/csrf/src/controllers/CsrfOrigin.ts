import { CsrfFailures, type CsrfFailure, type CsrfOriginCheck } from '../types/csrf'
import { CsrfError } from './CsrfError'

/**
 * Allowlist já normalizada: origens exatas (`scheme://host[:porta]`) e padrões
 * ancorados.
 *
 * @internal
 */
export interface CsrfTrustedOrigins {
  readonly exact: ReadonlySet<string>
  readonly patterns: readonly RegExp[]
}

/**
 * Verificação de `Origin`/`Referer` (defesa em profundidade, OWASP).
 *
 * Origem do próprio servidor: com `selfOrigin` configurado, comparação por
 * origem completa (esquema + host + porta, RFC 6454 §4). Sem ela, fallback
 * documentado: só host:porta do header `Host` (como o `CrossOriginProtection`
 * do Go), pois atrás de um proxy TLS o servidor não sabe o esquema. As demais
 * origens só passam por igualdade exata com a allowlist ou por RegExp ancorada.
 *
 * @internal
 */
export class CsrfOrigin {
  /**
   * Normaliza a allowlist (`new URL(x).origin`); entrada inválida lança
   * `INVALID_CONFIG`. RegExps viram `^(?:fonte)$` sem as flags `g`/`y`
   * (sem estado de `lastIndex` e sem casar `https://example.com.attacker.net`).
   */
  static trusted(list: readonly (string | RegExp)[] = []): CsrfTrustedOrigins {
    const exact = new Set<string>()
    const patterns: RegExp[] = []
    for (const entry of list) {
      if (entry instanceof RegExp) {
        patterns.push(new RegExp(`^(?:${entry.source})$`, entry.flags.replace(/[gy]/g, '')))
        continue
      }
      exact.add(CsrfOrigin.origin(entry, 'trusted origin'))
    }
    return Object.freeze({ exact, patterns: Object.freeze(patterns) })
  }

  /** Origem serializada de uma entrada de config; inválida ou opaca lança `INVALID_CONFIG`. */
  static origin(entry: string, label: string): string {
    const origin = CsrfOrigin.parse(entry)
    if (!origin || origin === 'null') throw new CsrfError(`Invalid ${label}: ${JSON.stringify(entry)}`, 'INVALID_CONFIG')
    return origin
  }

  /** Origem serializada de uma URL, ou `undefined` se não for parseável. */
  static parse(value: string): string | undefined {
    try {
      return new URL(value).origin
    } catch {
      return undefined
    }
  }

  /** `true` se `origin` (serializada) está na allowlist. */
  static isTrusted(origin: string, trusted: CsrfTrustedOrigins): boolean {
    return trusted.exact.has(origin) || trusted.patterns.some((pattern) => pattern.test(origin))
  }

  /**
   * `true` se `origin` é a do próprio servidor: igualdade com `self` quando
   * configurado; senão (fallback) mesmo host:porta do header `Host`.
   */
  static isSelf(origin: string, headers: Readonly<Record<string, string>>, self?: ReadonlySet<string>): boolean {
    if (self) return self.has(origin)
    const host = headers.host
    if (!host) return false
    // `origin` já é serializada (`scheme://host[:porta]`, sem porta padrão).
    const sep = origin.indexOf('//')
    const scheme = origin.slice(0, sep)
    let expected = host.toLowerCase()
    const port = CsrfOrigin.#DEFAULT_PORTS[scheme]
    if (port && expected.endsWith(port)) expected = expected.slice(0, -port.length)
    return origin.slice(sep + 2) === expected
  }

  static readonly #DEFAULT_PORTS: Readonly<Record<string, string>> = { 'http:': ':80', 'https:': ':443' }

  /** Falha se `Origin` (ou, na falta dele, `Referer`) não for permitido. */
  static check(headers: Readonly<Record<string, string>>, mode: CsrfOriginCheck, trusted: CsrfTrustedOrigins, self?: ReadonlySet<string>): CsrfFailure | undefined {
    const source = headers.origin ?? headers.referer
    if (source === undefined || source === '') return mode === 'strict' ? CsrfFailures.ORIGIN_MISMATCH : undefined
    const origin = CsrfOrigin.parse(source)
    if (!origin || origin === 'null') return CsrfFailures.ORIGIN_MISMATCH
    return CsrfOrigin.isSelf(origin, headers, self) || CsrfOrigin.isTrusted(origin, trusted) ? undefined : CsrfFailures.ORIGIN_MISMATCH
  }
}
