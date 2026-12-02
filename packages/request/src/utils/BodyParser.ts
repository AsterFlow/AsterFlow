import { parse as parseForm } from 'querystring'
import { InvalidBodyError } from '../controllers/BodyReadError'

const decoder = new TextDecoder()

/** The only body parser: every runtime gives the handler the same value for the same bytes. */
export const BodyParser = {
  /**
   * Parses by `Content-Type` (case and parameters are ignored):
   *
   * - empty body, any type: `{}`;
   * - `application/json` and `*+json`: the JSON value;
   * - `application/x-www-form-urlencoded`: an object (repeated fields become arrays);
   * - anything else: the text.
   *
   * @throws {InvalidBodyError} For malformed JSON.
   */
  parse(bytes: Uint8Array, contentType: string | undefined): unknown {
    if (bytes.byteLength === 0) return {}
    const text = decoder.decode(bytes)
    const type = BodyParser.mediaType(contentType)
    if (type === 'application/json' || type.endsWith('+json')) {
      try {
        return JSON.parse(text)
      } catch (cause) {
        throw new InvalidBodyError('Request body is not valid JSON', { cause })
      }
    }
    return type === 'application/x-www-form-urlencoded' ? parseForm(text) : text
  },

  /** Lowercase media type without parameters; `''` without a header. */
  mediaType(contentType: string | undefined): string {
    if (!contentType || contentType === 'application/json') return contentType ?? ''
    const end = contentType.indexOf(';')
    return (end === -1 ? contentType : contentType.slice(0, end)).trim().toLowerCase()
  }
}
