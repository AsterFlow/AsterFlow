import { CookieSigner, type ResolvedCookieState } from '@asterflow/cookie'
import { parseCookie, stringifySetCookie } from 'cookie'
import type { AnyAsterRequest } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import { DEFAULT_SESSION_CONFIG, DEFAULT_SESSION_COOKIE } from '../defaults'
import type { SessionConfig, SessionData } from '../types/session'
import type { Meta, SessionLocals, SessionState } from '../types/sessionManager'
import { MemoryStore } from './MemoryStore'
import { Session } from './Session'
import { SessionError } from './SessionError'
import { SessionIdGenerator } from './SessionIdGenerator'

/** Methods every store must have. */
/** Browsers cap cookie lifetimes at 400 days (RFC 6265bis §4.1.2.2). */
const MAX_AGE = 34_560_000
const STORE_METHODS = ['get', 'set', 'touch', 'destroy'] as const

/**
 * Per-app state (prototypes of the compiled classes; the per-request one lives in
 * `request.locals.session`), plus the persistence decision of the final `onSend`.
 */
export class SessionManager {
  static readonly #states = new WeakMap<object, SessionState>()
  static readonly #apps = new WeakMap<object, SessionState>()

  /**
   * Validates the config (fails on `listen()`). With `cookie` (the
   * `cookiePlugin` state, via `CookieState.for(app)`): without its own `secrets` it uses
   * its signer, and its defaults go under `config.cookie` (the session
   * config wins). Without either secret it throws `SECRET_MISSING`.
   */
  static resolve(config: SessionConfig = {}, cookie?: ResolvedCookieState): SessionState {
    const merged = { ...DEFAULT_SESSION_CONFIG, ...SessionManager.#defined(config) }
    const { secrets, idleTimeout, absoluteTimeout, cookieName } = merged
    const own = secrets !== undefined && secrets.length > 0
    const signer = own ? new CookieSigner(secrets, merged) : cookie?.signer
    if (!signer) {
      throw new SessionError('The session plugin requires `secrets` (its own or the cookie plugin\'s)', 'SECRET_MISSING')
    }
    if (!Number.isSafeInteger(idleTimeout) || idleTimeout <= 0 || idleTimeout > MAX_AGE) {
      throw new SessionError(`Invalid idleTimeout: ${String(idleTimeout)}`, 'INVALID_OPTION')
    }
    if (!Number.isSafeInteger(absoluteTimeout) || absoluteTimeout < 0 || (absoluteTimeout > 0 && absoluteTimeout < idleTimeout)) {
      throw new SessionError(`Invalid absoluteTimeout: ${String(absoluteTimeout)} (0 or >= idleTimeout)`, 'INVALID_OPTION')
    }
    const store = merged.store ?? new MemoryStore<SessionData>()
    const missing = STORE_METHODS.filter((method) => typeof store[method] !== 'function')
    if (missing.length > 0) {
      throw new SessionError(`Invalid store: missing ${missing.map((method) => `\`${method}()\``).join(', ')}`, 'INVALID_OPTION')
    }
    // The cookie defaults `maxAge`/`expires` do not apply: the validity comes from the timeouts.
    const shared = { ...cookie?.defaults, maxAge: undefined, expires: undefined }
    const options = Object.freeze({ ...DEFAULT_SESSION_COOKIE, ...SessionManager.#defined(shared), ...SessionManager.#defined(merged.cookie ?? {}) })
    // Probe: `cookie` throws `TypeError` here for an invalid name or attribute, on `listen()`.
    stringifySetCookie({ ...options, name: cookieName, value: 'probe', maxAge: idleTimeout })
    const generateId = merged.generateId ?? SessionIdGenerator.generate
    return Object.freeze({
      signer,
      store,
      cookieName,
      cookie: options,
      idleTimeout,
      absoluteTimeout,
      rolling: merged.rolling,
      saveUninitialized: merged.saveUninitialized,
      saveOnError: merged.saveOnError,
      generateId,
      validateId: merged.validateId ?? (generateId === SessionIdGenerator.generate ? SessionIdGenerator.isValid : SessionIdGenerator.isToken)
    })
  }

  /** @internal Binds the state to the app and to the prototypes of its compiled classes. */
  static install(state: SessionState, app: object, ...prototypes: object[]): void {
    SessionManager.#apps.set(app, state)
    for (const prototype of prototypes) SessionManager.#states.set(prototype, state)
  }

  /** Closes the app store (`onClose` hook). */
  static async close(app: object): Promise<void> {
    await SessionManager.#apps.get(app)?.store.close?.()
  }

  /** State of the app that created `target` (walks the prototype chain). */
  static of(target: object): SessionState | undefined {
    for (let proto = Object.getPrototypeOf(target) as object | null; proto; proto = Object.getPrototypeOf(proto) as object | null) {
      const state = SessionManager.#states.get(proto)
      if (state) return state
    }
    return undefined
  }

  /** Session of the request, loaded once (lazy: the store is only read here). The type comes from `SessionData`. */
  static session(request: AnyAsterRequest): Promise<Session<SessionData>> {
    let pending = request.locals.session
    if (!pending) {
      const state = SessionManager.of(request)
      if (!state) return Promise.reject(new SessionError('The session plugin is not installed on this app', 'STATE_MISSING'))
      const meta: Meta = { state, stale: [], hadCookie: false, rotated: false, done: false }
      pending = Object.assign(meta, { session: SessionManager.#load(request, meta) })
      request.locals.session = pending
    }
    return pending.session
  }

  /**
   * @internal
   * Final `onSend` hook: persists the session once (nothing if `session()` was not
   * called) and writes the `Set-Cookie` on the response that actually goes out, including the
   * 500 that replaces a hook that threw. Store errors bubble up (the core logs them and
   * replaces the response with a 500, without a cookie).
   */
  static finalize(request: AnyAsterRequest, response: AsterResponse): Promise<void> | undefined {
    const pending = request.locals.session
    // Session never used: synchronous no-op (no promise allocated on the hot path).
    if (!pending) return undefined
    return SessionManager.#finalize(pending, response)
  }

  static async #finalize(pending: SessionLocals, response: AsterResponse): Promise<void> {
    if (!pending.done) {
      pending.done = true
      await SessionManager.#persist(pending, response)
    }
    // Once per response. With the `cookiePlugin` in the app, the line goes into its scope
    // map (name + Domain + Path: a handler `response.cookie(sid)` does not
    // produce a second line); alone, the core `appendCookie`.
    const { line, state } = pending
    if (line && pending.appliedTo !== response) {
      pending.appliedTo = response
      if (response.setCookieLine) response.setCookieLine(state.cookieName, line, state.cookie)
      else response.appendCookie(line)
    }
  }

  static async #persist(pending: SessionLocals, response: AsterResponse): Promise<void> {
    // A load failure already became the handler error.
    const session = await pending.session.catch(() => undefined)
    if (!session) return
    const { state, stale } = pending
    const { store } = state

    if (stale.length > 0) await Promise.all(stale.splice(0).map((id) => store.destroy(id)))

    if (session.isDestroyed) {
      if (pending.hadCookie) SessionManager.#clear(pending)
      return
    }

    const status = response.getStatus()
    if (status >= 500 && !state.saveOnError) {
      // Old ID already removed (regenerate/expired) and the new one is not saved: the browser drops the dead cookie.
      if (pending.hadCookie && session.isNew) SessionManager.#clear(pending)
      return
    }

    const now = Date.now()
    const remaining = state.absoluteTimeout > 0 ? Math.floor((session.createdAt + state.absoluteTimeout * 1000 - now) / 1000) : Infinity
    // Max-Age and TTL never go past the absolute deadline.
    const ttl = Math.max(1, Math.min(state.idleTimeout, remaining))
    const half = state.idleTimeout * 500
    // Inactivity: reads also renew, throttled (only after half the window)
    // and only if the deadline actually moves forward (near the absolute deadline the TTL does not grow).
    const idle = !session.isNew && session.expiresAt - now < half && now + ttl * 1000 - session.expiresAt >= half
    const save = session.isModified || (session.isNew && session.isPersistent)
    const touch = !session.isNew && (state.rolling || session.isTouched || pending.rotated || idle)
    if (!save && !touch) {
      // Invalid/expired/unknown cookie and nothing saved: clears it in the browser.
      if (pending.hadCookie && session.isNew) SessionManager.#clear(pending)
      return
    }

    const record = { data: session.toJSON(), createdAt: session.createdAt, expiresAt: now + ttl * 1000 }
    const stored = save ? await store.set(session.id, record, ttl, { create: session.isNew }) : await store.touch(session.id, record, ttl)
    // Ended by another request (logout, regenerate) while this one ran: it stays ended, and the
    // cookie that request sent is not overwritten with the dead ID.
    if (!stored) return
    pending.line = stringifySetCookie({ ...state.cookie, name: state.cookieName, value: state.signer.sign(state.cookieName, session.id), maxAge: ttl })
  }

  static async #load(request: AnyAsterRequest, pending: Meta): Promise<Session<SessionData>> {
    const { state } = pending
    const now = Date.now()
    const init = { generateId: state.generateId, saveUninitialized: state.saveUninitialized, onStale: (id: string) => pending.stale.push(id) }
    // With the cookiePlugin in the app, `getCookie` reuses its cached parse (request.locals.cookie).
    const raw = request.getCookie ? request.getCookie(state.cookieName) : parseCookie(request.getHeaders().cookie ?? '')[state.cookieName]
    if (raw !== undefined) {
      pending.hadCookie = true
      const result = state.signer.unsign(state.cookieName, raw)
      // Never adopts an ID unknown to the store (session fixation).
      if (result && state.validateId(result.value)) {
        const record = await state.store.get(result.value)
        if (record) {
          // The idle deadline is the TTL of the store; only the absolute one is checked here.
          if (state.absoluteTimeout === 0 || record.createdAt + state.absoluteTimeout * 1000 > now) {
            pending.rotated = result.rotated
            return new Session({ ...init, id: result.value, data: record.data, createdAt: record.createdAt, expiresAt: record.expiresAt, isNew: false })
          }
          pending.stale.push(result.value)
        }
      }
    }
    return new Session({ ...init, id: state.generateId(), data: {}, createdAt: now, expiresAt: now + state.idleTimeout * 1000, isNew: true })
  }

  static #clear(pending: Meta): void {
    const { state } = pending
    pending.line = stringifySetCookie({ ...state.cookie, name: state.cookieName, value: '', maxAge: 0, expires: new Date(0) })
  }

  /** Removes `undefined` keys (they do not override the defaults). */
  static #defined<T extends object>(value: T): Partial<T> {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>
  }
}
