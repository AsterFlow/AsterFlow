/** Top-level media types of the IANA registry (RFC 6838 §4.2). */
export type MimeTopLevel = 'application' | 'audio' | 'font' | 'image' | 'message' | 'model' | 'multipart' | 'text' | 'video'

/** Common upload types, listed so the editor suggests them. */
export type CommonMimeType =
  | 'application/json'
  | 'application/octet-stream'
  | 'application/pdf'
  | 'application/zip'
  | 'application/gzip'
  | 'application/xml'
  | 'application/msword'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  | 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  | 'audio/mpeg'
  | 'audio/ogg'
  | 'audio/wav'
  | 'audio/webm'
  | 'font/woff2'
  | 'image/avif'
  | 'image/gif'
  | 'image/jpeg'
  | 'image/png'
  | 'image/svg+xml'
  | 'image/webp'
  | 'text/csv'
  | 'text/html'
  | 'text/markdown'
  | 'text/plain'
  | 'video/mp4'
  | 'video/ogg'
  | 'video/webm'

/** A media type with a registered top-level type (`image/png`, `application/vnd.foo+json`...). */
export type KnownMimeType = CommonMimeType | `${MimeTopLevel}/${string}`

/**
 * Accepted MIME type: the common ones are suggested and `(string & {})` lets any other through.
 * A template type here would hide the suggestions, so it stays out of this union.
 */
export type MimeType = CommonMimeType | (string & {})
