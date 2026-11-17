import type { ContentSecurityPolicyOptions, CspDisableDefaultSrc, CspNonceSource, CspSource } from '../types/helmet'
import { HelmetValidation } from './HelmetValidation'

/** Nome de diretiva aceito (camelCase ou kebab-case), como no helmet. */
const DIRECTIVE_NAME = /^[a-z](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/
/** Nome já em kebab-case (CSP3 §2.2, `directive-name`, em minúsculas): barra `script-Src` -> `script--src`. */
const KEBAB_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** Diretivas com `source-list` (CSP3 §2.3.1): só aqui valem as palavras-chave, nonces e hashes. */
const SOURCE_LIST = /^(?:[a-z-]+-src(?:-elem|-attr)?|base-uri|form-action|frame-ancestors)$/
/**
 * Palavras-chave entre aspas das diretivas que não são `source-list`:
 * Trusted Types §4.1/§4.2 (`'script'`, `'none'`, `'allow-duplicates'`) e WebRTC (`'allow'`, `'block'`).
 */
const DIRECTIVE_KEYWORDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['require-trusted-types-for', new Set(['script'])],
  ['trusted-types', new Set(['none', 'allow-duplicates'])],
  ['webrtc', new Set(['allow', 'block'])],
  // `ancestor-source-list` (CSP3 §6.4.2): só `'self'`/`'none'`, nada de nonce, hash ou `'unsafe-*'`.
  ['frame-ancestors', new Set(['self', 'none'])]
])
/**
 * Diretivas fora de `source-list` em que uma palavra-chave sem aspas nunca é válida (o
 * valor só aceita a forma entre aspas). Em `report-to`, `trusted-types` etc. `none`/`self`
 * sem aspas são nomes legais (grupo de relatório, nome de política).
 */
const BARE_KEYWORD_FORBIDDEN = new Set(['require-trusted-types-for', 'webrtc'])
/** Diretivas conhecidas cuja gramática não tem tokens entre aspas (CSP3 §6.3.2, §6.5). */
const UNQUOTED_ONLY = new Set(['sandbox', 'report-to', 'report-uri', 'plugin-types'])
/** Flags de sandbox do HTML (atributo `sandbox` do iframe), usadas pela diretiva `sandbox` (CSP3 §6.3.2). */
const SANDBOX_FLAGS = new Set([
  'allow-downloads', 'allow-forms', 'allow-modals', 'allow-orientation-lock', 'allow-pointer-lock',
  'allow-popups', 'allow-popups-to-escape-sandbox', 'allow-presentation', 'allow-same-origin',
  'allow-scripts', 'allow-storage-access-by-user-activation', 'allow-top-navigation',
  'allow-top-navigation-by-user-activation', 'allow-top-navigation-to-custom-protocols'
])
/** Uma flag `allow-*` que ainda não conhecemos: aceita com aviso, para flags futuras. */
const SANDBOX_FLAG = /^allow-[a-z0-9-]+$/
/** Um token entre aspas bem formado numa diretiva desconhecida (futura): aceito como está. */
const GENERIC_KEYWORD = /^[a-z0-9-]+$/i
/** Diretivas em que um nonce tem efeito (CSP3 §6.7.3). */
const NONCE_DIRECTIVE = /^(?:default|script|style)-src(?:-elem|-attr)?$/
/** CR/LF e outros caracteres de controle: injeção de cabeçalho. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/
/** `;` separa diretivas e `,` separa políticas: nunca dentro de um valor. */
const SEPARATOR = /[;,]/
/**
 * Um token de fonte: só ASCII visível (CSP3 §2.2, `serialized-source-list`;
 * RFC 9110 §5.5). Fora disso o `Headers.set` lançaria em toda resposta.
 */
const VISIBLE_ASCII = /^[\x21-\x7e]+$/
/** Palavras-chave que só valem entre aspas simples. */
const KEYWORDS = new Set([
  'self', 'none', 'unsafe-inline', 'unsafe-eval', 'unsafe-hashes', 'wasm-unsafe-eval',
  'strict-dynamic', 'report-sample', 'inline-speculation-rules'
])
/** Prefixo de `nonce-source`/`hash-source` (CSP3 §2.3.1). */
const PREFIX = String.raw`(?:nonce-|sha(?:256|384|512)-)`
/** `base64-value` (CSP3 §2.3.1), aceitando também base64url. */
const B64 = String.raw`[A-Za-z0-9+/_-]+={0,2}`
const NONCE_OR_HASH_PREFIX = new RegExp(`^${PREFIX}`, 'i')
/** `nonce-source`/`hash-source` completo, sem as aspas: prefixo + `base64-value` não vazio. */
const NONCE_OR_HASH_SOURCE = new RegExp(`^${PREFIX}${B64}$`, 'i')
/** Tamanho em base64 (sem `=`) de cada digest: 32, 48 e 64 bytes (CSP3 §6.7.2.6). */
const HASH_LENGTHS: ReadonlyMap<string, readonly [number, number]> = new Map([
  ['sha256', [43, 44]],
  ['sha384', [64, 64]],
  ['sha512', [86, 88]]
])
const STATIC_NONCE = /^'nonce-/i
const NONE = '\'none\''
/** Um token entre aspas simples, sem aspas no meio (CSP3 §2.3.1, `keyword-source`/`nonce-source`/`hash-source`). */
const QUOTED = /^'([^']+)'$/
/** Diretivas sem valor (CSP3 §6.4.1 e CSP Mixed Content §3.1): a lista precisa ser vazia. */
const VALUELESS = new Set(['upgrade-insecure-requests', 'block-all-mixed-content'])
/** Diretivas que não caem no `default-src` quando presentes (CSP3 §6.8.1): um `NONCE` só no `default-src` não vale nelas. */
const NONCE_FALLBACK_TARGETS = ['script-src', 'script-src-elem', 'style-src', 'style-src-elem']
const UNSAFE_INLINE = '\'unsafe-inline\''
/** `base64-value` da gramática `nonce-source` (CSP3), aceitando também base64url. */
const NONCE_VALUE = new RegExp(`^${B64}$`)
/** Marca a posição do nonce no template; nunca aparece num valor (CONTROL é recusado). */
const MARKER = '\u0000'

/** Defaults do helmet v8, em kebab-case. */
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
 * Content-Security-Policy validada e pré-compilada uma vez. `value()` sem nonce
 * devolve a string pronta; com nonce, só junta as partes do template.
 *
 * ```ts
 * new ContentSecurityPolicy({ directives: { scriptSrc: ["'self'", ContentSecurityPolicy.NONCE] } })
 * ```
 */
export class ContentSecurityPolicy {
  /** Marcador do nonce por resposta numa lista de fontes (`script-src*`, `style-src*`, `default-src`). */
  static readonly NONCE = Symbol('asterflow.helmet.csp.nonce') as CspNonceSource
  /** Só em `defaultSrc`: remove o `default-src` exigido. Use apenas se souber o que está fazendo. */
  static readonly DANGEROUSLY_DISABLE_DEFAULT_SRC = Symbol('asterflow.helmet.csp.disableDefaultSrc') as CspDisableDefaultSrc

  readonly headerName: 'Content-Security-Policy' | 'Content-Security-Policy-Report-Only'
  readonly reportOnly: boolean
  readonly usesNonce: boolean
  readonly warnings: readonly string[]

  readonly #directives: ReadonlyMap<string, readonly CspSource[]>
  readonly #defaultSrcDisabled: boolean
  readonly #plain: string
  readonly #parts: readonly string[]

  /** Cópia nova das diretivas padrão (helmet v8), em kebab-case. */
  static getDefaultDirectives(): Record<string, string[]> {
    return Object.fromEntries(Object.entries(DEFAULT_DIRECTIVES).map(([name, sources]) => [name, [...sources]]))
  }

  /**
   * @param base política sobre a qual `directives` é mesclada (override de rota);
   *   sem ela, os defaults do helmet. `useDefaults: false` ignora as duas, inclusive
   *   o `reportOnly` da base: sem `reportOnly` explícito a política é aplicada (enforce).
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
      if (!KEBAB_NAME.test(name)) throw new TypeError(`helmet: ${JSON.stringify(key)} is not a valid Content-Security-Policy directive name`)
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
      // Sem nonce, `'unsafe-inline'` voltaria a valer (CSP3 §6.7.3.3): a versão sem nonce o
      // remove das diretivas com `NONCE`, então ela é tão estrita quanto a com nonce.
      const withNonce = sources.includes(ContentSecurityPolicy.NONCE)
      plain.push([name, ...sources.filter((source) => typeof source === 'string' && !(withNonce && source.toLowerCase() === UNSAFE_INLINE))].join(' '))
      template.push([name, ...sources.map((source) => typeof source === 'string' ? source : MARKER)].join(' '))
    }
    this.#plain = plain.join(';')
    this.#parts = template.join(';').split(MARKER)
    this.usesNonce = this.#parts.length > 1
    // Guarda final: o valor compilado precisa ser aceito pelo `Headers` (falha no `listen()`, não por requisição).
    new Headers().set(this.headerName, this.#plain)
    this.warnings = Object.freeze(this.#collectWarnings())
  }

  /** Diretivas resolvidas (kebab-case); `NONCE` aparece como o próprio símbolo. */
  get directives(): ReadonlyMap<string, readonly CspSource[]> {
    return this.#directives
  }

  /**
   * Valor do cabeçalho. Sem `nonce` (ou sem `NONCE` nas diretivas) devolve a
   * string pré-calculada, sem o marcador; com ele, `'nonce-<valor>'` no lugar.
   */
  value(nonce?: string): string {
    if (nonce === undefined || !this.usesNonce) return this.#plain
    if (!NONCE_VALUE.test(nonce)) throw new TypeError('helmet: a CSP nonce must be a base64 value')
    return this.#parts.join(`'nonce-${nonce}'`)
  }

  /**
   * Normaliza o valor de uma diretiva numa lista de tokens validados. Uma
   * string (ou um item da lista) com várias fontes separadas por espaço é
   * quebrada e cada token validado sozinho.
   */
  static #sources(name: string, value: unknown): CspSource[] {
    let list: unknown[]
    if (typeof value === 'string') list = [value]
    else if (typeof value === 'object' && value !== null && Symbol.iterator in value) list = [...(value as Iterable<unknown>)]
    else throw new TypeError(`helmet: the "${name}" directive must be a list of sources, a string or null`)
    // Fontes repetidas saem uma vez só (palavras-chave entre aspas sem diferenciar caixa).
    const sources = new Map<unknown, CspSource>()
    for (const source of list) {
      if (source === ContentSecurityPolicy.NONCE) {
        if (!NONCE_DIRECTIVE.test(name)) throw new TypeError(`helmet: ContentSecurityPolicy.NONCE is only valid in default-src, script-src* and style-src*, not "${name}"`)
        sources.set(source, ContentSecurityPolicy.NONCE)
        continue
      }
      if (typeof source !== 'string') throw new TypeError(`helmet: the "${name}" directive has a non-string source: ${String(source)}`)
      if (CONTROL.test(source)) throw new TypeError(`helmet: the "${name}" directive has a control character (CR/LF) in ${JSON.stringify(source)}`)
      if (source.trim() === '') {
        throw new TypeError(`helmet: the "${name}" directive has an empty source; use an empty list for no sources, or "'none'"`)
      }
      for (const token of source.trim().split(/ +/)) {
        const valid = ContentSecurityPolicy.#token(name, token)
        const key = valid.startsWith('\'') ? valid.toLowerCase() : valid
        if (!sources.has(key)) sources.set(key, valid)
      }
    }
    if (VALUELESS.has(name) && sources.size > 0) throw new TypeError(`helmet: the "${name}" directive takes no value; use an empty list`)
    return [...sources.values()]
  }

  static #token(name: string, token: string): string {
    if (SEPARATOR.test(token)) throw new TypeError(`helmet: the "${name}" directive has an invalid value ${JSON.stringify(token)} (";" and "," are not allowed)`)
    if (!VISIBLE_ASCII.test(token)) {
      throw new TypeError(`helmet: the "${name}" directive has ${JSON.stringify(token)}, which is not visible ASCII; percent-encode or punycode it`)
    }
    const sourceList = SOURCE_LIST.test(name)
    // Sem aspas: uma palavra-chave, ou um nonce/hash completo sem ponto (um host como
    // `nonce-cdn.example.com` é um `host-source` válido, CSP3 §2.3.1). Fora de `source-list`
    // só onde a forma sem aspas nunca vale (`none` é um nome legal em `report-to`).
    const bare = sourceList ? KEYWORDS : BARE_KEYWORD_FORBIDDEN.has(name) ? DIRECTIVE_KEYWORDS.get(name) : undefined
    if (bare?.has(token.toLowerCase()) || (sourceList && NONCE_OR_HASH_SOURCE.test(token) && !token.includes('.'))) {
      throw new TypeError(`helmet: the "${name}" directive has "${token}", which should be quoted ("'${token}'")`)
    }
    // Só parece um token entre aspas se começa com `'`, tem `"`, ou termina em `'` sem ser
    // uma URL (um `'` no fim de um caminho é um `pchar` legal, RFC 3986).
    const urlLike = token.includes(':') || token.includes('/')
    if (token.startsWith('\'') || token.includes('"') || (token.endsWith('\'') && !urlLike)) {
      if (UNQUOTED_ONLY.has(name)) {
        throw new TypeError(`helmet: the "${name}" directive has ${JSON.stringify(token)}, but it takes no quoted tokens`)
      }
      const inner = QUOTED.exec(token)?.[1]
      if (inner === undefined || !ContentSecurityPolicy.#quoted(name, sourceList, inner)) {
        throw new TypeError(`helmet: the "${name}" directive has ${JSON.stringify(token)}, which is not a known keyword, nonce or hash in single quotes (e.g. "'self'")`)
      }
    }
    if (name === 'sandbox' && !SANDBOX_FLAG.test(token.toLowerCase())) {
      throw new TypeError(`helmet: the "sandbox" directive has ${JSON.stringify(token)}, which is not a sandbox flag (e.g. "allow-scripts")`)
    }
    return token
  }

  /** O conteúdo de um token entre aspas é válido para a diretiva `name`? */
  static #quoted(name: string, sourceList: boolean, inner: string): boolean {
    const keywords = DIRECTIVE_KEYWORDS.get(name)
    if (keywords) return keywords.has(inner.toLowerCase())
    if (!sourceList) return GENERIC_KEYWORD.test(inner)
    if (NONCE_OR_HASH_PREFIX.test(inner)) {
      if (!NONCE_OR_HASH_SOURCE.test(inner)) return false
      ContentSecurityPolicy.#hashLength(name, inner)
      return true
    }
    return KEYWORDS.has(inner.toLowerCase())
  }

  /** Um hash truncado nunca casa com nada (CSP3 §6.7.2.6): o tamanho tem de bater com o algoritmo. */
  static #hashLength(name: string, inner: string): void {
    const dash = inner.indexOf('-')
    const lengths = HASH_LENGTHS.get(inner.slice(0, dash).toLowerCase())
    if (!lengths) return
    const value = inner.slice(dash + 1)
    if (value.replace(/=+$/, '').length !== lengths[0]) {
      const algorithm = inner.slice(0, dash).toUpperCase().replace('SHA', 'SHA-')
      throw new TypeError(`helmet: the "${name}" directive has '${inner.slice(0, dash + 1)}...', which must be a base64 ${algorithm} digest (${lengths[1]} chars)`)
    }
  }

  #collectWarnings(): string[] {
    const warnings: string[] = []
    if (this.reportOnly && !this.#directives.has('report-uri') && !this.#directives.has('report-to')) {
      warnings.push('Content-Security-Policy-Report-Only has no report-uri or report-to directive, so violations are reported nowhere')
    }
    if (this.reportOnly && this.#directives.has('upgrade-insecure-requests')) {
      warnings.push('upgrade-insecure-requests is ignored in Content-Security-Policy-Report-Only')
    }
    for (const [name, sources] of this.#directives) {
      if (sources.length > 1 && sources.some((source) => typeof source === 'string' && source.toLowerCase() === NONE)) {
        warnings.push(`'none' in ${name} is ignored because other sources are listed`)
      }
      if (sources.some((source) => typeof source === 'string' && STATIC_NONCE.test(source))) {
        warnings.push(`a static 'nonce-...' in ${name} is the same on every response; use ContentSecurityPolicy.NONCE`)
      }
      const nonceOrHash = sources.some((source) => typeof source !== 'string' || (source.startsWith('\'') && NONCE_OR_HASH_PREFIX.test(source.slice(1))))
      if (nonceOrHash && sources.some((source) => typeof source === 'string' && source.toLowerCase() === UNSAFE_INLINE)) {
        warnings.push(sources.includes(ContentSecurityPolicy.NONCE)
          ? `'unsafe-inline' in ${name} is ignored by browsers that support nonces, and it is dropped from responses that never read cspNonce`
          : `'unsafe-inline' in ${name} is ignored by browsers when a nonce or hash is present`)
      }
    }
    for (const flag of this.#directives.get('sandbox') ?? []) {
      if (typeof flag === 'string' && !SANDBOX_FLAGS.has(flag.toLowerCase())) warnings.push(`sandbox flag "${flag}" is not known and may be ignored by browsers`)
    }
    if (this.#directives.get('default-src')?.includes(ContentSecurityPolicy.NONCE)) {
      for (const name of NONCE_FALLBACK_TARGETS) {
        if (this.#directives.get(name)?.includes(ContentSecurityPolicy.NONCE) === false) {
          warnings.push(`NONCE in default-src is not used for ${name}; add ContentSecurityPolicy.NONCE to ${name}`)
        }
      }
    }
    return warnings
  }
}
