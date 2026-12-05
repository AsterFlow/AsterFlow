import type { ContentSecurityPolicyOptions, CspDisableDefaultSrc, CspNonceSource, CspSource } from '../types/helmet'
import { HelmetValidation } from './HelmetValidation'

/** Accepted directive name (camelCase or kebab-case), as in helmet. */
const DIRECTIVE_NAME = /^[a-z][a-zA-Z0-9-]*$/
/** Directives where a nonce takes effect (CSP3 §6.7.3). */
const NONCE_DIRECTIVE = /^(?:default|script|style)-src(?:-elem|-attr)?$/
/** Header injection: control characters, `;` (directives) and `,` (policies) never go in a source. */
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f;,]/
/** Keywords that only work in single quotes; helmet refuses them bare too. */
const KEYWORDS = new Set(['self', 'none', 'unsafe-inline', 'unsafe-eval', 'unsafe-hashes', 'wasm-unsafe-eval', 'strict-dynamic', 'report-sample'])
const UNSAFE_INLINE = '\'unsafe-inline\''
/** `base64-value` of the `nonce-source` grammar, also accepting base64url. */
const NONCE_VALUE = /^[A-Za-z0-9+/_-]+={0,2}$/
/** Marks the nonce position in the template; never appears in a value (control characters are refused). */
const MARKER = '\u0000'

/** helmet v8 defaults, in kebab-case. */
const DEFAULT_DIRECTIVES: Readonly<Record<string, readonly string[]>> = {
  'default-src': ['\'self\''],
  'base-uri': ['\'self\''],
  'font-src': ['\'self\'', 'https:', 'data:'],
  'form-action': ['\'self\''],
  'frame-ancestors': ['\'self\''],
  'img-src': ['\'self\'', 'data:'],
  'object-src': ['\'none\''],
  'script-src': ['\'self\''],
  'script-src-attr': ['\'none\''],
  'style-src': ['\'self\'', 'https:', '\'unsafe-inline\''],
  'upgrade-insecure-requests': []
}

/**
 * Content-Security-Policy validated and precompiled once. `value()` without a nonce
 * returns the ready string; with a nonce, it only joins the template parts.
 *
 * ```ts
 * new ContentSecurityPolicy({ directives: { scriptSrc: ["'self'", ContentSecurityPolicy.NONCE] } })
 * ```
 */
export class ContentSecurityPolicy {
  /** Per-response nonce marker in a source list (`script-src*`, `style-src*`, `default-src`). */
  static readonly NONCE = Symbol('asterflow.helmet.csp.nonce') as CspNonceSource
  /** Only in `defaultSrc`: removes the required `default-src`. Use only if you know what you are doing. */
  static readonly DANGEROUSLY_DISABLE_DEFAULT_SRC = Symbol('asterflow.helmet.csp.disableDefaultSrc') as CspDisableDefaultSrc

  readonly headerName: 'Content-Security-Policy' | 'Content-Security-Policy-Report-Only'
  readonly reportOnly: boolean
  readonly usesNonce: boolean
  readonly warnings: readonly string[]

  readonly #directives: ReadonlyMap<string, readonly CspSource[]>
  readonly #defaultSrcDisabled: boolean
  readonly #plain: string
  readonly #parts: readonly string[]

  /** New copy of the default directives (helmet v8), in kebab-case. */
  static getDefaultDirectives(): Record<string, string[]> {
    return Object.fromEntries(Object.entries(DEFAULT_DIRECTIVES).map(([name, sources]) => [name, [...sources]]))
  }

  /**
   * @param base policy that `directives` is merged onto (route override);
   *   without it, the helmet defaults. `useDefaults: false` ignores both, including
   *   the base `reportOnly`: without an explicit `reportOnly` the policy is enforced.
   */
  constructor(options: ContentSecurityPolicyOptions = {}, base?: ContentSecurityPolicy) {
    HelmetValidation.options('contentSecurityPolicy', options)
    HelmetValidation.keys('contentSecurityPolicy', options, ['directives', 'useDefaults', 'reportOnly'])
    const useDefaults = HelmetValidation.flag('contentSecurityPolicy.useDefaults', options.useDefaults, true)
    this.reportOnly = HelmetValidation.flag('contentSecurityPolicy.reportOnly', options.reportOnly, useDefaults ? (base?.reportOnly ?? false) : false)
    this.headerName = this.reportOnly ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy'

    const start: Iterable<readonly [string, readonly CspSource[]]> = !useDefaults ? [] : base ? base.#directives : Object.entries(DEFAULT_DIRECTIVES)
    const directives = new Map(start)
    let defaultSrcDisabled = useDefaults && base ? base.#defaultSrcDisabled : false
    const seen = new Set<string>()
    const own = options.directives === undefined ? {} : HelmetValidation.options('contentSecurityPolicy.directives', options.directives)
    for (const [key, value] of Object.entries(own)) {
      if (!DIRECTIVE_NAME.test(key)) throw new TypeError(`helmet: ${JSON.stringify(key)} is not a valid Content-Security-Policy directive name`)
      const name = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
      if (seen.has(name)) throw new TypeError(`helmet: Content-Security-Policy has more than one "${name}" directive`)
      seen.add(name)

      if (value === ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC) {
        if (name !== 'default-src') throw new TypeError(`helmet: DANGEROUSLY_DISABLE_DEFAULT_SRC is only valid for default-src, not "${name}"`)
        directives.delete(name)
        defaultSrcDisabled = true
        continue
      }
      if (value === null) {
        if (name === 'default-src') throw new TypeError('helmet: Content-Security-Policy needs a default-src but it was set to `null`. Use ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC to disable it')
        directives.delete(name)
        continue
      }
      directives.set(name, ContentSecurityPolicy.#sources(name, value))
      if (name === 'default-src') defaultSrcDisabled = false
    }

    if (directives.size === 0) throw new TypeError('helmet: Content-Security-Policy has no directives. Disable it with contentSecurityPolicy: false instead')
    if (!defaultSrcDisabled && !directives.has('default-src')) {
      throw new TypeError('helmet: Content-Security-Policy needs a default-src. Use ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC to disable it')
    }

    this.#directives = directives
    this.#defaultSrcDisabled = defaultSrcDisabled
    const plain: string[] = []
    const template: string[] = []
    for (const [name, sources] of directives) {
      // Without a nonce, `'unsafe-inline'` would take effect again (CSP3 §6.7.3.3): the nonce-less version
      // removes it from directives with `NONCE`, so it is as strict as the nonce version.
      const withNonce = sources.includes(ContentSecurityPolicy.NONCE)
      plain.push([name, ...sources.filter((source) => typeof source === 'string' && !(withNonce && source.toLowerCase() === UNSAFE_INLINE))].join(' '))
      template.push([name, ...sources.map((source) => typeof source === 'string' ? source : MARKER)].join(' '))
    }
    this.#plain = plain.join(';')
    this.#parts = template.join(';').split(MARKER)
    this.usesNonce = this.#parts.length > 1
    // Final guard: the compiled value must be accepted by `Headers` (fails at `listen()`, not per request).
    new Headers().set(this.headerName, this.#plain)
    this.warnings = Object.freeze(this.reportOnly && !directives.has('report-uri') && !directives.has('report-to')
      ? ['Content-Security-Policy-Report-Only has no report-uri or report-to directive, so violations are reported nowhere']
      : [])
  }

  /** Resolved directives (kebab-case); `NONCE` appears as the symbol itself. */
  get directives(): ReadonlyMap<string, readonly CspSource[]> {
    return this.#directives
  }

  /**
   * Header value. Without `nonce` (or without `NONCE` in the directives) returns the
   * precomputed string, without the marker; with it, `'nonce-<value>'` in its place.
   */
  value(nonce?: string): string {
    if (nonce === undefined || !this.usesNonce) return this.#plain
    if (!NONCE_VALUE.test(nonce)) throw new TypeError('helmet: a CSP nonce must be a base64 value')
    return this.#parts.join(`'nonce-${nonce}'`)
  }

  /**
   * Normalizes a directive value into a list of sources. Only what would break the
   * header is refused (control characters, `;`, `,`) plus bare keywords, like helmet;
   * the CSP grammar itself is left to the browser.
   */
  static #sources(name: string, value: unknown): CspSource[] {
    let list: unknown[]
    if (typeof value === 'string') list = [value]
    else if (typeof value === 'object' && value !== null && Symbol.iterator in value) list = [...(value as Iterable<unknown>)]
    else throw new TypeError(`helmet: the "${name}" directive must be a list of sources, a string or null`)
    const sources = new Set<CspSource>()
    for (const source of list) {
      if (source === ContentSecurityPolicy.NONCE) {
        if (!NONCE_DIRECTIVE.test(name)) throw new TypeError(`helmet: ContentSecurityPolicy.NONCE is only valid in default-src, script-src* and style-src*, not "${name}"`)
        sources.add(ContentSecurityPolicy.NONCE)
        continue
      }
      if (typeof source !== 'string') throw new TypeError(`helmet: the "${name}" directive has a non-string source: ${String(source)}`)
      for (const token of source.trim().split(/ +/).filter(Boolean)) {
        if (UNSAFE.test(token)) throw new TypeError(`helmet: the "${name}" directive has an invalid value ${JSON.stringify(token)} (control characters, ";" and "," are not allowed)`)
        if (KEYWORDS.has(token.toLowerCase())) throw new TypeError(`helmet: the "${name}" directive has "${token}", which should be quoted ("'${token}'")`)
        sources.add(token)
      }
    }
    return [...sources]
  }
}
