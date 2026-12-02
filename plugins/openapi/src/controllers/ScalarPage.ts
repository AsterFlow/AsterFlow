import { createHash } from 'node:crypto'
import type { ScalarPageOptions } from '../types/scalarPage'

/** HTML page of the docs UI (Scalar API Reference loaded from the CDN). */
export class ScalarPage {
  /** `base64-value` grammar of a `nonce-source` (CSP3 §2.3.1). */
  static readonly NONCE = /^[A-Za-z0-9+/_-]+={0,2}$/
  /** SRI token accepted as a `hash-source` in the CSP. */
  static readonly INTEGRITY_HASH = /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/

  /** Exact content of the inline `<script>` (basis of the CSP hash). */
  readonly inlineScript: string
  /** CSP source `'sha256-...'` of the inline script (alternative to the nonce). */
  readonly inlineHash: string
  /**
   * CSP source of the CDN script: the full URL (without query/fragment), not the
   * origin (allowing all of `https://cdn.jsdelivr.net` would allow any npm
   * package); only the origin if the URL has no path; `undefined` if it is
   * relative or not http(s).
   */
  readonly cdnSource: string | undefined
  /** `script-src` without a nonce: CDN (or `'self'`), SRI hashes and the inline script hash. */
  readonly scriptSources: string

  constructor(readonly options: ScalarPageOptions) {
    const config = ScalarPage.escapeJson({ ...options.configuration, url: options.specUrl })
    this.inlineScript = `Scalar.createApiReference('#app', ${config})`
    this.inlineHash = `'sha256-${createHash('sha256').update(this.inlineScript).digest('base64')}'`
    this.cdnSource = ScalarPage.#source(options.cdn)
    // CSP3 allows matching external scripts with `integrity` by hash-source.
    const integrity = typeof options.integrity === 'string'
      ? options.integrity.split(/\s+/).filter((token) => ScalarPage.INTEGRITY_HASH.test(token)).map((token) => `'${token}'`)
      : []
    this.scriptSources = [this.cdnSource ?? '\'self\'', ...integrity, this.inlineHash].join(' ')
  }

  static #source(cdn: string): string | undefined {
    if (!URL.canParse(cdn)) return undefined
    const url = new URL(cdn)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
    if (url.pathname === '/') return url.origin
    // `;` and `,` separate directives/policies: they must be percent-encoded.
    return `${url.origin}${url.pathname.replace(/;/g, '%3B').replace(/,/g, '%2C')}`
  }

  /** `true` if `nonce` follows the CSP `base64-value` grammar. */
  static isValidNonce(nonce: string): boolean {
    return ScalarPage.NONCE.test(nonce)
  }

  /** Escapes text for HTML content/attributes. */
  static escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
  }

  /**
   * JSON safe inside `<script>`: `<`, `>`, `&` and U+2028/U+2029 become
   * `\uXXXX` escapes, keeping `</script>` from closing the tag (OWASP).
   */
  static escapeJson(value: unknown): string {
    return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
  }

  /** HTML of the page; `nonce` goes into both `<script>` tags. */
  render(nonce?: string): string {
    const { title, cdn, integrity } = this.options
    const nonceAttr = nonce ? ` nonce="${ScalarPage.escapeHtml(nonce)}"` : ''
    const integrityAttr = integrity ? ` integrity="${ScalarPage.escapeHtml(integrity)}" crossorigin="anonymous"` : ''
    return [
      '<!doctype html>',
      '<html lang="en">',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      `<title>${ScalarPage.escapeHtml(title)}</title>`,
      '</head>',
      '<body>',
      '<div id="app"></div>',
      `<script src="${ScalarPage.escapeHtml(cdn)}"${integrityAttr}${nonceAttr}></script>`,
      `<script${nonceAttr}>${this.inlineScript}</script>`,
      '</body>',
      '</html>'
    ].join('\n')
  }
}
