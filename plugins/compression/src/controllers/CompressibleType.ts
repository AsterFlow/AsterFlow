/**
 * Filtro padrão de `Content-Type` comprimível: texto, JSON/XML/JS (inclusive
 * sufixos `+json`/`+xml`), NDJSON, form-urlencoded, GraphQL, CSV, SVG, WASM e
 * fontes não comprimidas. Casa a essência inteira do media type (sem parâmetros). Imagens
 * raster, vídeo/áudio, arquivos já comprimidos e `text/event-stream` (SSE
 * precisa de flush imediato) ficam de fora.
 */
export class CompressibleType {
  static readonly PATTERN = /^(?:text\/(?!event-stream$)|.*[+/](?:json|text|xml|javascript)$|application\/(?:x-)?(?:javascript|ndjson|www-form-urlencoded)$|application\/(?:wasm|graphql|csv|xml)$|image\/svg\+xml$|font\/(?:ttf|otf)$|application\/vnd\.ms-fontobject$)/i

  /** Tipos comprimíveis por extensão: usado quando um 304 chega sem `Content-Type`. */
  static readonly EXTENSIONS: Readonly<Record<string, string>> = {
    '.html': 'text/html', '.htm': 'text/html', '.css': 'text/css', '.txt': 'text/plain',
    '.csv': 'text/csv', '.md': 'text/markdown', '.js': 'text/javascript', '.mjs': 'text/javascript',
    '.cjs': 'text/javascript', '.json': 'application/json', '.map': 'application/json',
    '.webmanifest': 'application/manifest+json', '.xml': 'application/xml', '.svg': 'image/svg+xml',
    '.wasm': 'application/wasm', '.ttf': 'font/ttf', '.otf': 'font/otf', '.eot': 'application/vnd.ms-fontobject'
  }

  /** `Content-Type` de uma extensão (`.js` ou `js`, sem diferenciar maiúsculas); `undefined` se desconhecida. */
  static byExtension(ext: string): string | undefined {
    const key = (ext.startsWith('.') ? ext : `.${ext}`).toLowerCase()
    return Object.hasOwn(CompressibleType.EXTENSIONS, key) ? CompressibleType.EXTENSIONS[key] : undefined
  }

  static test(contentType: string | undefined): boolean {
    if (!contentType) return false
    return CompressibleType.PATTERN.test(contentType.split(';')[0]!.trim())
  }
}
