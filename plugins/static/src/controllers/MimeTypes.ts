/** Content-Type por extensão (sem dependências externas). */
export class MimeTypes {
  static readonly DEFAULT = 'application/octet-stream'

  static readonly TYPES: Readonly<Record<string, string>> = {
    html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
    cjs: 'text/javascript', json: 'application/json', map: 'application/json', txt: 'text/plain',
    md: 'text/markdown', csv: 'text/csv', xml: 'application/xml', svg: 'image/svg+xml',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp', woff: 'font/woff', woff2: 'font/woff2',
    ttf: 'font/ttf', otf: 'font/otf', wasm: 'application/wasm', pdf: 'application/pdf',
    zip: 'application/zip', gz: 'application/gzip', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
    mp4: 'video/mp4', webm: 'video/webm', webmanifest: 'application/manifest+json', manifest: 'application/manifest+json'
  }

  /** Tipo da extensão (sem ponto, qualquer caixa); `extra` tem prioridade. */
  static lookup(ext: string, extra: Record<string, string> = {}): string {
    const key = ext.replace(/^\./, '').toLowerCase()
    return extra[key] ?? MimeTypes.TYPES[key] ?? MimeTypes.DEFAULT
  }

  /** Adiciona `; charset=utf-8` aos tipos textuais. */
  static withCharset(type: string): string {
    if (type.includes('charset=')) return type
    const textual = type.startsWith('text/') || /^application\/(json|xml|javascript|manifest\+json)$/.test(type) || type === 'image/svg+xml'
    return textual ? `${type}; charset=utf-8` : type
  }
}
