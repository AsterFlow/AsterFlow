import { MimeTypes } from '@asterflow/response'

/** `Content-Type` of a served file. */
export class StaticContentType {
  static readonly DEFAULT = 'application/octet-stream'

  /** Type for an extension (`.js` or `js`, any case), with the charset of textual types; `extra` takes precedence. */
  static of(extension: string, extra: Readonly<Record<string, string>> = {}): string {
    const key = extension.replace(/^\./, '').toLowerCase()
    const type = Object.hasOwn(extra, key) ? extra[key] : undefined
    return StaticContentType.withCharset(type ?? MimeTypes.byExtension(key) ?? StaticContentType.DEFAULT)
  }

  /** Adds `; charset=utf-8` to textual types. */
  static withCharset(type: string): string {
    if (type.includes('charset=')) return type
    const textual = type.startsWith('text/') || /^application\/(json|xml|javascript|manifest\+json)$/.test(type) || type === 'image/svg+xml'
    return textual ? `${type}; charset=utf-8` : type
  }
}
