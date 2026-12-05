import type { Stats } from 'node:fs'
import { allowsRange, fresh, preconditionFailed } from 'fresh'
import type { RequestHeaders, Validators } from '../types/conditional'

/** Validators and conditional requests (RFC 9110 §8.8 and §13) through `fresh`. */
export class StaticConditional {
  /**
   * Hexadecimal ETag; `suffix` tells variants apart. Weak:
   * `W/"<size>-<mtime>"`. Strong (`strong`): `"<size>-<mtime>-<inode>"`.
   */
  static etag(stat: Pick<Stats, 'size' | 'mtimeMs'> & Partial<Pick<Stats, 'ino'>>, suffix = '', strong = false): string {
    const base = `${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}`
    return strong ? `"${base}-${(stat.ino ?? 0).toString(16)}${suffix}"` : `W/"${base}${suffix}"`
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
