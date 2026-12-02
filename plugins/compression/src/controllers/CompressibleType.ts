/**
 * Default filter for compressible `Content-Type`: text, JSON/XML/JS (including
 * `+json`/`+xml` suffixes), NDJSON, form-urlencoded, GraphQL, CSV, SVG, WASM and
 * uncompressed fonts. Matches the whole media type essence (no parameters). Raster
 * images, video/audio, already-compressed files and `text/event-stream` (SSE
 * needs immediate flushing) are excluded.
 */
export class CompressibleType {
  static readonly PATTERN = /^(?:text\/(?!event-stream$)|.*[+/](?:json|text|xml|javascript)$|application\/(?:x-)?(?:javascript|ndjson|www-form-urlencoded)$|application\/(?:wasm|graphql|csv|xml)$|image\/svg\+xml$|font\/(?:ttf|otf)$|application\/vnd\.ms-fontobject$)/i

  static test(contentType: string | undefined): boolean {
    if (!contentType) return false
    return CompressibleType.PATTERN.test(contentType.split(';')[0]!.trim())
  }
}
