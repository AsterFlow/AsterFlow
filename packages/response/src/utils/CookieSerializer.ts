/** Atributos de `AsterResponse.setCookie(name, value, options)` (RFC 6265bis §4.1). */
export interface CookieOptions {
  domain?: string
  path?: string
  /** Segundos (inteiro). `0` ou negativo expira o cookie. */
  maxAge?: number
  expires?: Date
  httpOnly?: boolean
  secure?: boolean
  sameSite?: 'Strict' | 'Lax' | 'None'
  partitioned?: boolean
  priority?: 'Low' | 'Medium' | 'High'
}

/** Erro de validação de um cookie (nome, valor ou atributos inválidos). */
export class CookieError extends TypeError {
  constructor(message: string) {
    super(message)
    this.name = 'CookieError'
  }
}

/** Serializa e valida linhas `Set-Cookie`. */
export class CookieSerializer {
  /** `token` da RFC 9110 §5.6.2. */
  static readonly TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
  /** `cookie-octet` da RFC 6265 §4.1.1 (sem aspas externas). */
  static readonly VALUE = /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*$/
  /** Valor de atributo: sem `;` nem caracteres de controle. */
  // eslint-disable-next-line no-control-regex -- é justamente o que a regra rejeita
  static readonly ATTRIBUTE = /^[^\x00-\x1F\x7F;]*$/

  /** Chave de identidade de uma linha: `(nome, domínio, path)`. */
  static key(name: string, options: CookieOptions = {}): string {
    return `${name}|${options.domain?.toLowerCase() ?? ''}|${options.path ?? ''}`
  }

  /** Linha `Set-Cookie` completa; lança `CookieError` para entrada inválida. */
  static serialize(name: string, value: string, options: CookieOptions = {}): string {
    if (!CookieSerializer.TOKEN.test(name)) throw new CookieError(`Invalid cookie name: ${JSON.stringify(name)}`)
    const quoted = value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    if (!CookieSerializer.VALUE.test(quoted ? value.slice(1, -1) : value)) throw new CookieError(`Invalid value for cookie "${name}"`)
    const parts = [`${name}=${value}`]
    if (options.domain !== undefined) parts.push(`Domain=${CookieSerializer.attribute(name, 'Domain', options.domain)}`)
    if (options.path !== undefined) parts.push(`Path=${CookieSerializer.attribute(name, 'Path', options.path)}`)
    if (options.maxAge !== undefined) {
      if (!Number.isInteger(options.maxAge)) throw new CookieError(`Max-Age of cookie "${name}" must be an integer`)
      parts.push(`Max-Age=${options.maxAge}`)
    }
    if (options.expires !== undefined) {
      if (Number.isNaN(options.expires.getTime())) throw new CookieError(`Expires of cookie "${name}" is an invalid date`)
      parts.push(`Expires=${options.expires.toUTCString()}`)
    }
    if (options.httpOnly) parts.push('HttpOnly')
    if (options.secure) parts.push('Secure')
    if (options.sameSite !== undefined) {
      if (options.sameSite === 'None' && !options.secure) throw new CookieError(`Cookie "${name}" with SameSite=None must be Secure`)
      parts.push(`SameSite=${options.sameSite}`)
    }
    if (options.partitioned) {
      if (!options.secure) throw new CookieError(`Partitioned cookie "${name}" must be Secure`)
      parts.push('Partitioned')
    }
    if (options.priority !== undefined) parts.push(`Priority=${options.priority}`)
    CookieSerializer.checkPrefix(name, options)
    return parts.join('; ')
  }

  /** Regras dos prefixos `__Secure-` e `__Host-` (RFC 6265bis §4.1.3), sem diferenciar caixa. */
  private static checkPrefix(name: string, options: CookieOptions): void {
    const lower = name.toLowerCase()
    if (lower.startsWith('__secure-') && !options.secure) throw new CookieError(`Cookie "${name}" requires Secure`)
    if (lower.startsWith('__host-') && (!options.secure || options.domain !== undefined || options.path !== '/')) {
      throw new CookieError(`Cookie "${name}" requires Secure, Path=/ and no Domain`)
    }
  }

  private static attribute(name: string, attribute: string, value: string): string {
    if (!CookieSerializer.ATTRIBUTE.test(value)) throw new CookieError(`Invalid ${attribute} for cookie "${name}"`)
    return value
  }
}
