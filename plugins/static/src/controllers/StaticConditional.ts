import type { Stats } from 'node:fs'

import type { RequestHeaders, Validators } from '../types/conditional'

/** Validators and conditional requests (RFC 9110 §8.8 and §13). */
export class StaticConditional {
  /**
   * Hexadecimal ETag; `suffix` tells variants apart. Weak:
   * `W/"<size>-<mtime>"`. Strong (`strong`): `"<size>-<mtime>-<inode>"`.
   */
  static etag(stat: Pick<Stats, 'size' | 'mtimeMs'> & Partial<Pick<Stats, 'ino'>>, suffix = '', strong = false): string {
    const base = `${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}`
    return strong ? `"${base}-${(stat.ino ?? 0).toString(16)}${suffix}"` : `W/"${base}${suffix}"`
  }

  /** Strong comparison (§8.8.3.2): both tags strong and equal. */
  static strongMatch(a: string, b: string): boolean {
    const left = a.trim()
    return !left.startsWith('W/') && !b.startsWith('W/') && left === b
  }

  /**
   * `true` when a precondition fails (412, §13.2.2): If-Match (strong
   * comparison, `*` matches any existing file) or, without it,
   * If-Unmodified-Since (an invalid date is ignored).
   */
  static preconditionFailed(headers: RequestHeaders, { etag, mtime }: Validators): boolean {
    const match = headers['if-match']
    if (match !== undefined) {
      if (match.trim() === '*') return false
      return etag === undefined || !match.split(',').some((tag) => StaticConditional.strongMatch(tag, etag))
    }
    const since = headers['if-unmodified-since']
    if (since === undefined || mtime === undefined) return false
    const sinceSeconds = StaticConditional.seconds(since)
    return sinceSeconds !== undefined && Math.floor(mtime.getTime() / 1000) > sinceSeconds
  }

  /** Removes the `W/` for the weak comparison. */
  static opaque(tag: string): string {
    return tag.trim().replace(/^W\//, '')
  }

  /** Valid HTTP date in seconds, or `undefined`. */
  static seconds(value: string): number | undefined {
    const time = Date.parse(value)
    return Number.isNaN(time) ? undefined : Math.floor(time / 1000)
  }

  /**
   * `true` when the response can be a 304. If-None-Match (weak comparison,
   * `*` and lists) takes precedence; If-Modified-Since only applies without it, with
   * a valid date that is not in the future.
   */
  static isFresh(headers: RequestHeaders, { etag, mtime }: Validators): boolean {
    const noneMatch = headers['if-none-match']
    if (noneMatch !== undefined) {
      if (noneMatch.trim() === '*') return true
      if (etag === undefined) return false
      const target = StaticConditional.opaque(etag)
      return noneMatch.split(',').some((tag) => StaticConditional.opaque(tag) === target)
    }

    const since = headers['if-modified-since']
    if (since === undefined || mtime === undefined) return false
    const sinceSeconds = StaticConditional.seconds(since)
    if (sinceSeconds === undefined || sinceSeconds * 1000 > Date.now()) return false
    return Math.floor(mtime.getTime() / 1000) <= sinceSeconds
  }

  /**
   * If-Range (§13.1.5): strong comparison, so a weak ETag never matches (with
   * the default `etag: true`, only the date form works; use `etag: 'strong'`).
   * The date form requires exact equality with Last-Modified and that it is
   * a strong validator (§8.8.2.2: modified at least 1 s ago); without
   * Last-Modified sent (`mtime` absent) it never matches.
   */
  static ifRangeMatches(value: string | undefined, { etag, mtime }: Validators): boolean {
    if (value === undefined) return true
    const trimmed = value.trim()
    if (trimmed.startsWith('"') || trimmed.startsWith('W/')) return etag !== undefined && StaticConditional.strongMatch(trimmed, etag)
    if (mtime === undefined || Date.now() - mtime.getTime() < 1000) return false
    return StaticConditional.seconds(trimmed) === Math.floor(mtime.getTime() / 1000)
  }
}
