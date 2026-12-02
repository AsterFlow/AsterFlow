import type { CookieOptions, CookieSignerOptions } from '@asterflow/cookie'

/**
 * Session data. It is the single source of the `request.session()` type: augment it via
 * declaration merging:
 * `declare module '@asterflow/session' { interface SessionData { userId?: string } }`.
 */
export interface SessionData {}

/** Codes of `SessionError`. */
export type SessionErrorCode = 'SECRET_MISSING' | 'INVALID_OPTION' | 'STATE_MISSING' | 'DESTROYED'

/** Value kept in the store: the data plus the time metadata (Unix ms). */
export interface SessionRecord<D extends object = SessionData> {
  /** Session data. */
  data: Partial<D>
  /** Creation (Unix ms): the absolute deadline is counted from here. */
  createdAt: number
  /**
   * Idle deadline when the record was last written (Unix ms). Informative: the TTL of the
   * store decides when an idle session ends. A `touch` that also updates it lets the plugin
   * space out the renewals; one that does not only causes more `touch` calls.
   */
  expiresAt: number
}

/** Options of `SessionStore.set`. */
export interface SessionSetOptions {
  /**
   * `true`: new ID, write the record. `false`: update only if the ID still exists and has
   * not expired. Writing a missing ID would undo a logout that happened meanwhile.
   */
  create: boolean
}

/**
 * Session store. The store owns the idle expiration: an entry lives for `ttl` seconds
 * after the last `set` or `touch`, and then it does not exist for any method. Check an
 * implementation with `SessionStoreCheck.run(store)`. Methods may also be synchronous.
 */
export interface SessionStore<D extends object = SessionData> {
  /** Reads the session record; `undefined` if absent or past its TTL. */
  get(id: string): Promise<SessionRecord<D> | undefined> | SessionRecord<D> | undefined
  /**
   * Writes the record with a TTL in seconds, atomically with the check `create: false` asks for
   * (Redis: `SET key value EX ttl XX`). Returns `false` when there was nothing to update.
   */
  set(id: string, record: SessionRecord<D>, ttl: number, options: SessionSetOptions): Promise<boolean> | boolean
  /** Removes the session from the store (no error if it is absent). */
  destroy(id: string): Promise<void> | void
  /** Restarts the TTL without rewriting the data. Returns `false`, and creates nothing, when the ID is absent. */
  touch(id: string, record: SessionRecord<D>, ttl: number): Promise<boolean> | boolean
  /** Called on the app's `onClose` (e.g. to stop timers). */
  close?(): Promise<void> | void
}

/** Attributes of the session cookie (`maxAge`/`expires` come from the timeouts). */
export type SessionCookieOptions = Omit<CookieOptions, 'maxAge' | 'expires'>

/**
 * Plugin config (`app.use(sessionPlugin, config)`). The data type comes
 * only from `SessionData` (declaration merging): the `store` must be compatible.
 */
export interface SessionConfig extends CookieSignerOptions {
  /** Required: `[0]` signs the ID, all verify (rotation). At least 32 bytes each. Without it `listen()` fails. */
  secrets?: string | readonly string[]
  /** Default: one `MemoryStore` per app. */
  store?: SessionStore
  /** Default `sid` (generic, no framework fingerprint). In production prefer `__Host-sid`. */
  cookieName?: string
  /** Default `Path=/; HttpOnly; SameSite=Lax`. Without `secure: true` the plugin warns on `listen()`. */
  cookie?: SessionCookieOptions
  /**
   * Seconds of inactivity until it expires (Max-Age and store TTL). Default 1800.
   * Reads also count: past half the window, the store is touched
   * and the cookie re-issued (throttled), even without `rolling`.
   */
  idleTimeout?: number
  /** Seconds from creation until it expires, even with `rolling`/`regenerate()`. Default 86400; `0` disables it. */
  absoluteTimeout?: number
  /** Renews cookie and TTL on every response that accessed the session. Default `false`. */
  rolling?: boolean
  /**
   * Saves new sessions even without data. Default `false`. Careful: with `true`,
   * any client without a cookie creates an entry in the store (in a full
   * `MemoryStore` that evicts real sessions).
   */
  saveUninitialized?: boolean
  /** Persists the session even when the response is a 5xx. Default `false` (old IDs are still removed). */
  saveOnError?: boolean
  /** ID generator. Default `SessionIdGenerator.generate` (256 bits). */
  generateId?: () => string
  /**
   * Validates the ID (signature already checked) before querying the store.
   * Default: `SessionIdGenerator.isValid` with the default generator; with a custom
   * `generateId`, 1 to 256 characters.
   */
  validateId?: (id: string) => boolean
}

/** Options of `session.regenerate()`. */
export interface RegenerateOptions {
  /** Keeps the data under the new ID. Default `true`. */
  keep?: boolean
  /** Restarts the absolute deadline (`createdAt = now`). Default `false`. */
  resetAbsolute?: boolean
}

/** Initial state of a `Session` (built by the `SessionManager`). */
export interface SessionInit<D extends object> {
  /** Session ID. */
  id: string
  /** Session data. */
  data: Partial<D>
  /** Creation (Unix ms). */
  createdAt: number
  /** Expiration (Unix ms). */
  expiresAt: number
  /** `true`: the ID did not come from the store (new session). */
  isNew: boolean
  /** A new session is saved even without data (`SessionConfig.saveUninitialized`). */
  saveUninitialized?: boolean
  /** Generator of new IDs (regenerate). */
  generateId: () => string
  /** @internal Receives each ID that stopped being valid (regenerate/destroy); the manager removes it from the store in `onSend`. */
  onStale?: (id: string) => void
}

/**
 * Resolved defaults of `SessionConfig` (validated by `DEFAULT_SESSION_CONFIG`).
 * @internal
 */
export type ResolvedDefaults = Required<Pick<SessionConfig, 'cookieName' | 'idleTimeout' | 'absoluteTimeout' | 'rolling' | 'saveUninitialized' | 'saveOnError'>>
