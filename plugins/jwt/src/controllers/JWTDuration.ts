import { JWTErrorCodes, type JWTDurationInput } from '../types/jwt'
import { JWTError } from './JWTError'

/** Durações de `expiresIn`/`notBefore`/`maxAge`: segundos ou `'<n>s|m|h|d|w'` (sem espaço, como o tipo `JWTDurationInput`). */
export class JWTDuration {
  static readonly UNITS: Readonly<Record<string, number>> = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 }
  static readonly PATTERN = /^(\d+(?:\.\d+)?)([smhdw])$/

  /** Segundos inteiros (arredondados para baixo); negativo, não finito ou inválido lança `PAYLOAD_INVALID`. */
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
