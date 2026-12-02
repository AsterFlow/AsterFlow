import type { JWTDurationInput } from '../types/jwt'
import { JWTError } from './JWTError'
import { JWTErrorCodes } from './JWTErrorCodes'

/** Durations of `expiresIn`/`notBefore`/`maxAge`: seconds or `'<n>s|m|h|d|w'` (no space, like the `JWTDurationInput` type). */
export class JWTDuration {
  static readonly UNITS: Readonly<Record<string, number>> = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 }
  static readonly PATTERN = /^(\d+(?:\.\d+)?)([smhdw])$/

  /** Whole seconds (rounded down); negative, non-finite or invalid throws `PAYLOAD_INVALID`. */
  static toSeconds(input: JWTDurationInput): number {
    if (typeof input === 'number') {
      if (!Number.isFinite(input) || input < 0) throw new JWTError('Duration must be a finite, non-negative number', JWTErrorCodes.PAYLOAD_INVALID)
      return Math.floor(input)
    }
    const match = typeof input === 'string' ? JWTDuration.PATTERN.exec(input) : null
    if (!match) throw new JWTError(`Invalid duration: ${String(input)}`, JWTErrorCodes.PAYLOAD_INVALID)
    return Math.floor(Number(match[1]) * JWTDuration.UNITS[match[2]!]!)
  }
}
