/** Códigos de `CookieError`. */
export type CookieErrorCode =
  | 'INVALID_NAME'
  | 'INVALID_VALUE'
  | 'INVALID_OPTION'
  | 'PREFIX_VIOLATION'
  | 'TOO_LARGE'
  | 'SECRET_MISSING'
  | 'INVALID_SECRET'
  | 'STATE_BOUND'

export type CookieSameSite = 'strict' | 'lax' | 'none' | 'Strict' | 'Lax' | 'None' | boolean
export type CookiePriority = 'low' | 'medium' | 'high' | 'Low' | 'Medium' | 'High'

/** Atributos do `Set-Cookie` (RFC 6265 / 6265bis). */
export interface CookieOptions {
  /** Segundos (inteiro seguro). `<= 0` expira o cookie. Tem precedência sobre `expires`. */
  maxAge?: number
  /** Data válida entre os anos 1601 e 9999, emitida como IMF-fixdate. */
  expires?: Date
  domain?: string
  path?: string
  secure?: boolean
  httpOnly?: boolean
  /** CHIPS: exige `secure`. */
  partitioned?: boolean
  /** `true` equivale a `Strict`; `'none'` exige `secure`. */
  sameSite?: CookieSameSite
  /** Atributo de extensão do Chrome. */
  priority?: CookiePriority
}

/** Config do plugin (`app.use(cookiePlugin, config)`). */
export interface CookieConfig {
  /** `[0]` assina; todos verificam (rotação de segredos). */
  secrets?: string | readonly string[]
  /** Atributos mesclados por baixo das opções de cada chamada (`response.cookie`). */
  defaults?: CookieOptions
}

/** Opções de `CookieSigner.sign`. */
export interface CookieSignOptions {
  /**
   * Validade no servidor, em segundos (inteiro > 0). A expiração vai dentro do
   * valor assinado (`valor.expiraEm.mac`) e `unsign` recusa o cookie depois dela,
   * mesmo que o navegador (ou um backup roubado) ainda o reenvie. Limitada a
   * `CookieSerializer.MAX_AGE` (400 dias), como o `Max-Age` enviado ao navegador.
   */
  maxAge?: number
  /**
   * Instante exato de expiração no servidor (no futuro; precisão de segundos,
   * arredondado para cima). Alternativa a `maxAge` (os dois juntos lançam
   * `INVALID_OPTION`); usado para reemitir um cookie mantendo o `expiresAt` original.
   * Também limitado a agora + 400 dias.
   */
  expiresAt?: Date
}

/**
 * Resultado (congelado) de `CookieSigner.unsign`: `rotated` indica que um segredo
 * antigo validou (reemita o cookie com `response.resignCookie`).
 */
export interface UnsignResult {
  readonly value: string
  readonly rotated: boolean
  /** Presente quando o cookie foi assinado com `maxAge` (expiração verificada no servidor). */
  readonly expiresAt?: Date
}

/** Item de `details.issues` no 422 de `.cookies(schema)`: só caminho e código, nunca o valor recebido. */
export interface CookieIssue {
  path: (string | number)[]
  code: string
}

/** Atributos padrão: `Path=/; HttpOnly; SameSite=Lax`. */
export const DEFAULT_COOKIE_OPTIONS: Readonly<CookieOptions> = Object.freeze({ path: '/', httpOnly: true, sameSite: 'lax' })

export const DEFAULT_COOKIE_CONFIG: CookieConfig = { defaults: DEFAULT_COOKIE_OPTIONS }

/**
 * Estado do plugin por requisição em `request.locals.cookie`.
 * @internal
 */
export interface CookieLocals {
  /** Cookies crus do header (congelados; separados da visão tipada em `request.cookies`). */
  raw?: Readonly<Record<string, string>>
  /** Resultado de `unsign` por nome (a verificação da rota e o handler não pagam o HMAC duas vezes). */
  unsigned?: Map<string, UnsignResult | undefined>
}

/** Escopo de uma linha `Set-Cookie` (RFC 6265 §5.3 passo 11: nome + Domain + Path). */
export type CookieScope = Pick<CookieOptions, 'domain' | 'path'>
