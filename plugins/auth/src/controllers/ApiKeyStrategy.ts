import type { AsterRequest } from '@asterflow/request'
import { AuthErrorCodes, type AuthUser } from '../types/auth'
import { AuthResult, type AuthOutcome } from './AuthResult'
import { AuthSecret } from './AuthSecret'
import { AuthStrategy } from './AuthStrategy'
import { AuthTokenSource } from './AuthTokenSource'

export interface ApiKeyStrategyOptions<User> {
  /** Nome da estratégia (padrão `'apiKey'`). */
  name?: string
  /** Esquema anunciado no `WWW-Authenticate` (padrão `'ApiKey'`). */
  scheme?: string
  /** Header lido (padrão `'x-api-key'`; `false` desliga). */
  header?: string | false
  /** Parâmetro de query (padrão `false`: desligado, a chave não deve ir na URL). */
  query?: string | false
  /** Fontes explícitas; quando informadas, `header`/`query` são ignorados. */
  sources?: readonly AuthTokenSource[]
  /** Chaves estáticas → usuário, comparadas em tempo constante (sem saída antecipada). */
  keys?: Readonly<Record<string, User>>
  /**
   * Validação dinâmica (banco, cache): `undefined`/`false` rejeita (401).
   * Exceção é falha de infraestrutura: 503 com `Retry-After` e log de erro.
   */
  validate?(key: string, request: AsterRequest): User | undefined | false | Promise<User | undefined | false>
}

/** API key por header (ou query, se habilitado). */
export class ApiKeyStrategy<User = AuthUser> extends AuthStrategy<User> {
  readonly name: string
  readonly scheme: string
  override readonly sources: readonly AuthTokenSource[]
  readonly #secrets: AuthSecret
  readonly #users: readonly User[]
  readonly #validate: ApiKeyStrategyOptions<User>['validate']

  constructor(options: ApiKeyStrategyOptions<User>) {
    super()
    if (!options.keys && !options.validate) throw new TypeError('ApiKeyStrategy needs `keys` or `validate`')
    this.name = options.name ?? 'apiKey'
    this.scheme = options.scheme ?? 'ApiKey'
    this.sources = options.sources ?? ApiKeyStrategy.defaultSources(options)
    this.#secrets = new AuthSecret(Object.keys(options.keys ?? {}))
    this.#users = Object.values(options.keys ?? {})
    this.#validate = options.validate
  }

  async authenticate(request: AsterRequest): Promise<AuthOutcome<User>> {
    const key = this.readCredential(request)
    if (typeof key !== 'string') return key

    const index = this.#secrets.indexOf(key)
    if (index !== -1) return AuthResult.success(this.#users[index]!)
    if (!this.#validate) return AuthResult.fail(AuthErrorCodes.TOKEN_INVALID)

    try {
      const user = await this.#validate(key, request)
      return user === undefined || user === false ? AuthResult.fail(AuthErrorCodes.TOKEN_INVALID) : AuthResult.success(user)
    } catch (error) {
      return AuthResult.fail(AuthErrorCodes.UNAVAILABLE, error)
    }
  }

  private static defaultSources({ header = 'x-api-key', query = false }: ApiKeyStrategyOptions<unknown>): AuthTokenSource[] {
    const sources: AuthTokenSource[] = []
    if (header) sources.push(AuthTokenSource.header(header))
    if (query) sources.push(AuthTokenSource.query(query))
    return sources
  }
}
