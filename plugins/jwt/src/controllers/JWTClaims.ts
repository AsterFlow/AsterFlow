import type { JWTPayload, JWTVerifyOptions } from '../types/jwt'
import { Base64Url } from './Base64Url'
import { JWTDuration } from './JWTDuration'
import { JWTError } from './JWTError'
import { JWTErrorCodes } from './JWTErrorCodes'

const C = JWTErrorCodes
const NUMERIC_DATES = ['exp', 'nbf', 'iat'] as const
const STRINGS = ['iss', 'sub', 'jti'] as const

/** Claims (RFC 7519 §4.1): types, presence and time window. */
export class JWTClaims {
  /** Claims required when `requiredClaims` is not set. */
  static readonly REQUIRED: readonly string[] = ['exp']

  static parse(segment: string): JWTPayload {
    const payload = Base64Url.decodeJSON<unknown>(segment)
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new JWTError('The JWT payload is not a JSON object', C.TOKEN_MALFORMED)
    }
    return payload as JWTPayload
  }

  /** Types of the registered claims (RFC 7519 §4.1); throws `CLAIM_INVALID`. Also used by `sign()`. */
  static assertTypes(payload: JWTPayload): void {
    const has = (claim: string) => Object.hasOwn(payload, claim)
    for (const claim of NUMERIC_DATES) {
      if (has(claim) && (typeof payload[claim] !== 'number' || !Number.isFinite(payload[claim]))) {
        throw new JWTError(`"${claim}" must be a NumericDate`, C.CLAIM_INVALID)
      }
    }
    for (const claim of STRINGS) {
      if (has(claim) && typeof payload[claim] !== 'string') throw new JWTError(`"${claim}" must be a string`, C.CLAIM_INVALID)
    }
    const aud = payload.aud
    if (has('aud') && typeof aud !== 'string' && !(Array.isArray(aud) && aud.every((value) => typeof value === 'string'))) {
      throw new JWTError('"aud" must be a string or an array of strings', C.CLAIM_INVALID)
    }
  }

  /** First claim of `requiredClaims` the payload does not carry. */
  static missing(payload: JWTPayload, { requiredClaims = JWTClaims.REQUIRED }: JWTVerifyOptions): string | undefined {
    return requiredClaims.find((claim) => payload[claim] === undefined)
  }

  /** `now` in seconds (may have a fraction). Throws the `JWTError` of the first problem found. */
  static validate(payload: JWTPayload, options: JWTVerifyOptions, now: number): void {
    const tolerance = options.clockTolerance ?? 0
    if (!Number.isFinite(tolerance) || tolerance < 0) throw new JWTError('clockTolerance must be a non-negative number', C.PAYLOAD_INVALID)
    const has = (claim: string) => Object.hasOwn(payload, claim)
    JWTClaims.assertTypes(payload)

    const required = new Set(options.requiredClaims ?? JWTClaims.REQUIRED)
    if (options.issuer !== undefined) required.add('iss')
    if (options.audience !== undefined) required.add('aud')
    if (options.subject !== undefined) required.add('sub')
    if (options.maxAge !== undefined) required.add('iat')
    for (const claim of required) {
      if (!has(claim)) throw new JWTError(`Missing required claim "${claim}"`, C.CLAIM_MISSING)
    }

    if (payload.exp !== undefined && now >= payload.exp + tolerance) throw new JWTError('The token expired', C.TOKEN_EXPIRED)
    if (payload.nbf !== undefined && now < payload.nbf - tolerance) throw new JWTError('The token is not valid yet', C.TOKEN_NOT_YET_VALID)
    if (options.maxAge !== undefined) {
      const iat = payload.iat!
      if (iat > now + tolerance) throw new JWTError('"iat" is in the future', C.CLAIM_INVALID)
      if (now - iat > JWTDuration.toSeconds(options.maxAge) + tolerance) throw new JWTError('The token is too old', C.TOKEN_TOO_OLD)
    }

    if (options.issuer !== undefined && !JWTClaims.list(options.issuer).includes(payload.iss!)) {
      throw new JWTError('Unexpected issuer', C.CLAIM_INVALID)
    }
    if (options.audience !== undefined) {
      const expected = JWTClaims.list(options.audience)
      if (!JWTClaims.list(payload.aud!).some((value) => expected.includes(value))) throw new JWTError('Unexpected audience', C.CLAIM_INVALID)
    } else if (has('aud') && (options.strictAudience ?? true)) {
      // RFC 7519 §4.1.3: a party that does not identify itself in `aud` MUST reject (token of another service; RFC 8725 §3.9).
      throw new JWTError('The token has an audience but none is configured', C.CLAIM_INVALID)
    }
    if (options.subject !== undefined && payload.sub !== options.subject) throw new JWTError('Unexpected subject', C.CLAIM_INVALID)
  }

  private static list(value: string | readonly string[]): readonly string[] {
    return typeof value === 'string' ? [value] : value
  }
}
