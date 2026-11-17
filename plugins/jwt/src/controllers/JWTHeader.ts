import { JWTErrorCodes, type JWTHeaderParameters } from '../types/jwt'
import { Base64Url } from './Base64Url'
import { JWTAlgorithm } from './JWTAlgorithm'
import { JWTError } from './JWTError'

const C = JWTErrorCodes

export interface JWTHeaderPolicy {
  algorithms: ReadonlySet<string>
  typ?: string
  crit?: Readonly<Record<string, boolean>>
}

/** Cabeçalho JOSE: parse estrito e as checagens de `alg`/`typ`/`crit`/`zip`/`cty`/`b64`. */
export class JWTHeader {
  /** Parâmetros registrados (RFC 7515 §4.1 / RFC 7516): não podem aparecer em `crit`. */
  static readonly REGISTERED: ReadonlySet<string> = new Set([
    'alg', 'jku', 'jwk', 'kid', 'x5u', 'x5c', 'x5t', 'x5t#S256', 'typ', 'cty', 'crit', 'enc', 'zip', 'epk', 'apu', 'apv', 'iv', 'tag', 'p2s', 'p2c'
  ])

  static parse(segment: string): JWTHeaderParameters {
    const header = Base64Url.decodeJSON<unknown>(segment)
    if (typeof header !== 'object' || header === null || Array.isArray(header)) {
      throw new JWTError('The JOSE header is not a JSON object', C.TOKEN_MALFORMED)
    }
    return header as JWTHeaderParameters
  }

  /**
   * Allowlist de `alg` (RFC 8725 §3.1), `zip` recusado (§3.6), JWT aninhado
   * (`cty: JWT`) e `b64: false` (RFC 7797) não suportados, `typ` explícito (§3.11)
   * e `crit` (RFC 7515 §4.1.11). `jku`/`x5u`/`jwk`/`x5c` nunca são usados.
   */
  static validate(header: JWTHeaderParameters, policy: JWTHeaderPolicy): void {
    JWTAlgorithm.get(header.alg)
    if (!policy.algorithms.has(header.alg)) throw new JWTError('Algorithm not allowed', C.ALG_NOT_ALLOWED)

    if (Object.hasOwn(header, 'zip')) throw new JWTError('Compressed tokens are not supported', C.TOKEN_MALFORMED)
    if (typeof header.cty === 'string' && JWTHeader.normalizeType(header.cty) === 'jwt') {
      throw new JWTError('Nested JWTs are not supported', C.TOKEN_MALFORMED)
    }
    if (header.b64 === false) throw new JWTError('Unencoded payloads are not supported', C.CRIT_UNSUPPORTED)

    if (Object.hasOwn(header, 'typ') && typeof header.typ !== 'string') throw new JWTError('Invalid "typ"', C.TYP_INVALID)
    if (policy.typ !== undefined && (header.typ === undefined || JWTHeader.normalizeType(header.typ) !== JWTHeader.normalizeType(policy.typ))) {
      throw new JWTError('Unexpected "typ"', C.TYP_INVALID)
    }

    if (Object.hasOwn(header, 'crit')) JWTHeader.validateCrit(header, policy.crit ?? {})
  }

  /** `application/AT+JWT` e `at+jwt` são iguais (RFC 7515 §4.1.9). */
  static normalizeType(value: string): string {
    const lower = value.toLowerCase()
    return lower.startsWith('application/') ? lower.slice('application/'.length) : lower
  }

  private static validateCrit(header: JWTHeaderParameters, understood: Readonly<Record<string, boolean>>): void {
    const crit: unknown = header.crit
    if (!Array.isArray(crit) || crit.length === 0) throw new JWTError('"crit" must be a non-empty array', C.CRIT_UNSUPPORTED)
    for (const name of crit) {
      if (
        typeof name !== 'string' ||
        JWTHeader.REGISTERED.has(name) ||
        !Object.hasOwn(header, name) ||
        understood[name] !== true
      ) {
        throw new JWTError('Unsupported critical header parameter', C.CRIT_UNSUPPORTED)
      }
    }
  }
}
