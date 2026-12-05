import { etag, type FileStats } from 'etag'
import { allowsRange, fresh, preconditionFailed } from 'fresh'
import type { RequestHeaders, Validators } from '../types/conditional'

/** Validators and conditional requests (RFC 9110 §8.8 and §13) through `fresh`. */
export class StaticConditional {
  /** ETag of a file through `etag` (size + mtime); `suffix` tells precompressed variants apart. */
  static etag(stat: FileStats, suffix = '', strong = false): string {
    return `${etag(stat, { weak: !strong }).slice(0, -1)}${suffix}"`
  }

  /** `true` when a precondition fails (412, §13.2.2): If-Match, or If-Unmodified-Since without it. */
  static preconditionFailed(headers: RequestHeaders, validators: Validators): boolean {
    return preconditionFailed(headers, StaticConditional.#response(validators))
  }

  /** `true` when the response can be a 304 (If-None-Match, or If-Modified-Since without it). */
  static isFresh(headers: RequestHeaders, validators: Validators): boolean {
    // RFC 9110 §13.1.3: a date later than the server's clock is ignored (`fresh` does not check it).
    const since = Date.parse(headers['if-modified-since'] ?? '')
    const checked = since > Date.now() ? { ...headers, 'if-modified-since': undefined } : headers
    return fresh(checked, StaticConditional.#response(validators))
  }

  /**
   * If-Range (§13.1.5): strong comparison, so a weak ETag never matches. The date form only
   * counts for a strong Last-Modified (§8.8.2.2: modified at least 1 s ago).
   */
  static ifRangeMatches(value: string | undefined, validators: Validators): boolean {
    const { mtime } = validators
    return allowsRange({ 'if-range': value }, StaticConditional.#response(validators), {
      lastModifiedIsStrong: mtime !== undefined && Date.now() - mtime.getTime() >= 1000
    })
  }

  static #response({ etag, mtime }: Validators): { getHeader(name: string): string | undefined } {
    return { getHeader: (name) => name === 'etag' ? etag : name === 'last-modified' ? mtime?.toUTCString() : undefined }
  }
}
