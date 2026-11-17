import type { CookieOptions } from '@asterflow/cookie'

/**
 * Dados da sessão. É a única fonte do tipo de `request.session()`: aumente via
 * declaration merging:
 * `declare module '@asterflow/session' { interface SessionData { userId?: string } }`.
 */
export interface SessionData {}

/** Códigos de `SessionError`. */
export type SessionErrorCode = 'SECRET_MISSING' | 'INVALID_OPTION' | 'STATE_MISSING' | 'DESTROYED'

/** Valor guardado no store: os dados mais os metadados de expiração (ms Unix). */
export interface SessionRecord<D extends object = SessionData> {
  data: Partial<D>
  createdAt: number
  expiresAt: number
}

/**
 * Store assíncrono de sessões (equivalente ao `Store` do express-session).
 * `ttl` é em segundos; um retorno síncrono também é aceito (`await`).
 */
export interface SessionStore<D extends object = SessionData> {
  get(id: string): Promise<SessionRecord<D> | undefined> | SessionRecord<D> | undefined
  set(id: string, record: SessionRecord<D>, ttl: number): Promise<void> | void
  destroy(id: string): Promise<void> | void
  /** Renova a validade sem regravar os dados (rolling / inatividade). */
  touch(id: string, record: SessionRecord<D>, ttl: number): Promise<void> | void
  /** Chamado no `onClose` do app (ex.: parar timers). */
  close?(): Promise<void> | void
}

/** Atributos do cookie de sessão (`maxAge`/`expires` vêm dos timeouts). */
export type SessionCookieOptions = Omit<CookieOptions, 'maxAge' | 'expires'>

/**
 * Config do plugin (`app.use(sessionPlugin, config)`). O tipo dos dados vem
 * só de `SessionData` (declaration merging): o `store` precisa ser compatível.
 */
export interface SessionConfig {
  /** Obrigatório: `[0]` assina o ID, todos verificam (rotação). Sem ele o `listen()` falha. */
  secrets?: string | readonly string[]
  /** Padrão: um `MemoryStore` por app. */
  store?: SessionStore
  /** Padrão `sid` (genérico, sem fingerprint de framework). Em produção prefira `__Host-sid`. */
  cookieName?: string
  /** Padrão `Path=/; HttpOnly; SameSite=Lax`. Sem `secure: true` o plugin avisa no `listen()`. */
  cookie?: SessionCookieOptions
  /**
   * Segundos de inatividade até expirar (Max-Age e TTL do store). Padrão 1800.
   * Leituras também contam: quando passa da metade da janela, o store é tocado
   * e o cookie reemitido (throttle), mesmo sem `rolling`.
   */
  idleTimeout?: number
  /** Segundos desde a criação até expirar, mesmo com `rolling`/`regenerate()`. Padrão 86400; `0` desativa. */
  absoluteTimeout?: number
  /** Renova cookie e TTL a cada resposta que acessou a sessão. Padrão `false`. */
  rolling?: boolean
  /**
   * Salva sessões novas mesmo sem dados. Padrão `false`. Cuidado: com `true`,
   * qualquer cliente sem cookie cria uma entrada no store (num `MemoryStore`
   * cheio isso despeja sessões reais).
   */
  saveUninitialized?: boolean
  /** Persiste a sessão mesmo quando a resposta é 5xx. Padrão `false` (IDs antigos ainda são removidos). */
  saveOnError?: boolean
  /** Gerador de IDs. Padrão `SessionIdGenerator.generate` (256 bits). */
  generateId?: () => string
  /**
   * Valida o ID (já com assinatura conferida) antes de consultar o store.
   * Padrão: `SessionIdGenerator.isValid` com o gerador padrão; com `generateId`
   * próprio, 1 a 256 caracteres.
   */
  validateId?: (id: string) => boolean
}

/** Opções de `session.regenerate()`. */
export interface RegenerateOptions {
  /** Mantém os dados no novo ID. Padrão `true`. */
  keep?: boolean
  /** Recomeça o prazo absoluto (`createdAt = agora`). Padrão `false`. */
  resetAbsolute?: boolean
}

type ResolvedDefaults = Required<Pick<SessionConfig, 'cookieName' | 'idleTimeout' | 'absoluteTimeout' | 'rolling' | 'saveUninitialized' | 'saveOnError'>>

export const DEFAULT_SESSION_COOKIE: Readonly<SessionCookieOptions> = Object.freeze({ path: '/', httpOnly: true, sameSite: 'lax' })

export const DEFAULT_SESSION_CONFIG = Object.freeze({
  cookieName: 'sid',
  idleTimeout: 1800,
  absoluteTimeout: 86_400,
  rolling: false,
  saveUninitialized: false,
  saveOnError: false
} satisfies ResolvedDefaults)
