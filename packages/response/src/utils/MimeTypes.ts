/**
 * Content-Type by file extension, shared by the plugins that serve or classify files.
 *
 * @internal
 */
export class MimeTypes {
  /** Extension (lowercase, without the dot) -> media type. */
  static readonly TYPES: Readonly<Record<string, string>> = Object.freeze({
    html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
    cjs: 'text/javascript', json: 'application/json', map: 'application/json', txt: 'text/plain',
    md: 'text/markdown', csv: 'text/csv', xml: 'application/xml', svg: 'image/svg+xml',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp', woff: 'font/woff', woff2: 'font/woff2',
    ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject', wasm: 'application/wasm',
    pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip', mp3: 'audio/mpeg',
    wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
    webmanifest: 'application/manifest+json', manifest: 'application/manifest+json'
  })

  /** Media type of an extension (`.js` or `js`, any case), or `undefined` when unknown. */
  static byExtension(extension: string): string | undefined {
    const key = (extension.startsWith('.') ? extension.slice(1) : extension).toLowerCase()
    return Object.hasOwn(MimeTypes.TYPES, key) ? MimeTypes.TYPES[key] : undefined
  }
}
