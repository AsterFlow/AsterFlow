import type { AsterRequest } from '@asterflow/request'
import type { AuthStrategy } from '../controllers/AuthStrategy'

/**
 * Registro global do usuário, aumentado pela aplicação:
 * `declare module '@asterflow/auth' { interface AuthRegister { user: MyUser } }`.
 */
export interface AuthRegister {}

/** Usuário padrão quando nada foi registrado. */
export type AuthDefaultUser = Record<string, unknown>

/** Usuário de um registro (`{ user: U }`), ou `AuthDefaultUser` se não houver. */
export type AuthResolveUser<Register> = Register extends { user: infer U extends object } ? U : AuthDefaultUser

/** Usuário efetivo: `AuthRegister['user']` ou `AuthDefaultUser`. */
export type AuthUser = AuthResolveUser<AuthRegister>

/**
 * Tipo ambiente de `request.user` (fora de rotas com `.auth()`): o usuário
 * registrado, ou `unknown` sem registro, para não colidir com
 * `request.extend({ user: ... })` de outros códigos.
 */
export type AuthAmbientUser = AuthResolveAmbientUser<AuthRegister>

/** `AuthAmbientUser` de um registro arbitrário (testável sem aumentar o módulo). */
export type AuthResolveAmbientUser<Register> = Register extends { user: infer U extends object } ? U : unknown

/** Dados da autenticação gravados em `request.auth`. */
export interface AuthInfo {
  /** Nome da estratégia que autenticou. */
  strategy: string
  roles: readonly string[]
  scopes: readonly string[]
}

/** Resultado de uma autenticação bem-sucedida. */
export interface AuthSuccess<User = AuthUser> extends AuthInfo {
  user: User
}

export interface AuthPluginConfig {
  /** `realm` dos desafios `WWW-Authenticate` (padrão `'asterflow'`). */
  realm: string
  /** Estratégias registradas; a ordem é a ordem de tentativa. */
  strategies: readonly AuthStrategy<unknown>[]
  /** Estratégias usadas quando a rota não informa `strategies` (padrão: todas). */
  defaultStrategies?: readonly string[]
  /** `Retry-After` (s) do 503 quando o provedor de chaves está fora (padrão: `DEFAULT_AUTH_CONFIG.retryAfter`). */
  retryAfter?: number
}

export const DEFAULT_AUTH_CONFIG: AuthPluginConfig & { retryAfter: number } = {
  realm: 'asterflow',
  strategies: [],
  retryAfter: 30
}

/** Opções de `.auth(options)` numa rota (e do `AuthMiddleware`/`app.auth.authenticate`). */
export interface AuthRouteOptions<User = AuthUser> {
  /** Nomes das estratégias aceitas nesta rota (padrão: `defaultStrategies` ou todas). */
  strategies?: readonly string[]
  /** Papéis aceitos: basta um (403 sem desafio se nenhum). */
  roles?: readonly string[]
  /** Escopos exigidos: todos (403 `insufficient_scope`). */
  scopes?: readonly string[]
  /** Sem credencial o handler roda com `request.user` `undefined`; credencial inválida continua 401. */
  optional?: boolean
  /** Autorização extra: qualquer coisa diferente de `true` responde 403; exceção é falha do servidor (500 `INTERNAL`, logado). */
  authorize?(user: User, request: AsterRequest): boolean | Promise<boolean>
}

export const AuthErrorCodes = {
  TOKEN_MISSING: 'TOKEN_MISSING',
  TOKEN_INVALID: 'TOKEN_INVALID',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  INVALID_REQUEST: 'INVALID_REQUEST',
  INSUFFICIENT_SCOPE: 'INSUFFICIENT_SCOPE',
  FORBIDDEN: 'FORBIDDEN',
  UNAVAILABLE: 'UNAVAILABLE',
  CONFIG_INVALID: 'CONFIG_INVALID',
  INTERNAL: 'INTERNAL'
} as const

export type AuthErrorCode = typeof AuthErrorCodes[keyof typeof AuthErrorCodes]

/** Códigos que uma estratégia pode devolver em `AuthResult.fail`. */
export type AuthFailureCode = Extract<AuthErrorCode, 'TOKEN_INVALID' | 'TOKEN_EXPIRED' | 'INVALID_REQUEST' | 'UNAVAILABLE' | 'INTERNAL'>

/** Código público (corpo HTTP): grosso de propósito, nunca revela o motivo exato. */
export type AuthPublicCode = Exclude<AuthErrorCode, 'CONFIG_INVALID'>

/** Parâmetros extras de um desafio `WWW-Authenticate` (RFC 6750 §3). */
export interface AuthChallengeParams {
  error?: 'invalid_request' | 'invalid_token' | 'insufficient_scope'
  description?: string
  scope?: string
}
