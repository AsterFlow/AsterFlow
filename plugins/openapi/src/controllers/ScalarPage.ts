import { createHash } from 'node:crypto'

export interface ScalarPageOptions {
  title: string
  cdn: string
  specUrl: string
  /** Subresource Integrity do `cdn`; `false`/ausente omite o atributo. */
  integrity?: string | false
  configuration?: Record<string, unknown>
}

/** Página HTML da UI de docs (Scalar API Reference carregado do CDN). */
export class ScalarPage {
  /** Gramática `base64-value` de um `nonce-source` (CSP3 §2.3.1). */
  static readonly NONCE = /^[A-Za-z0-9+/_-]+={0,2}$/
  /** Token de SRI aceito como `hash-source` na CSP. */
  static readonly INTEGRITY_HASH = /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/

  /** Conteúdo exato do `<script>` inline (base do hash CSP). */
  readonly inlineScript: string
  /** Fonte CSP `'sha256-...'` do script inline (alternativa ao nonce). */
  readonly inlineHash: string
  /**
   * Fonte CSP do script do CDN: a URL completa (sem query/fragmento), não a
   * origem (liberar `https://cdn.jsdelivr.net` inteiro libera qualquer pacote
   * npm); só a origem se a URL não tiver path; `undefined` se for relativa ou
   * não for http(s).
   */
  readonly cdnSource: string | undefined
  /** `script-src` sem nonce: CDN (ou `'self'`), hashes do SRI e do script inline. */
  readonly scriptSources: string

  constructor(readonly options: ScalarPageOptions) {
    const config = ScalarPage.escapeJson({ ...options.configuration, url: options.specUrl })
    this.inlineScript = `Scalar.createApiReference('#app', ${config})`
    this.inlineHash = `'sha256-${createHash('sha256').update(this.inlineScript).digest('base64')}'`
    this.cdnSource = ScalarPage.#source(options.cdn)
    // CSP3 permite casar scripts externos com `integrity` por hash-source.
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
    // `;` e `,` separam diretivas/políticas: precisam ir percent-encoded.
    return `${url.origin}${url.pathname.replace(/;/g, '%3B').replace(/,/g, '%2C')}`
  }

  /** `true` se `nonce` segue a gramática `base64-value` da CSP. */
  static isValidNonce(nonce: string): boolean {
    return ScalarPage.NONCE.test(nonce)
  }

  /** Escapa texto para conteúdo/atributo HTML. */
  static escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
  }

  /**
   * JSON seguro dentro de `<script>`: `<`, `>`, `&` e U+2028/U+2029 viram
   * escapes `\uXXXX`, impedindo `</script>` de fechar a tag (OWASP).
   */
  static escapeJson(value: unknown): string {
    return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
  }

  /** HTML da página; `nonce` vai nas duas tags `<script>`. */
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
