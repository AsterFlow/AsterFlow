import type { CookieSigner } from '@asterflow/cookie'
import type { AsterResponse } from '@asterflow/response'
import type { Session } from '../controllers/Session'
import type { SessionCookieOptions, SessionData, SessionStore } from './session'

/** Resolved config of an app. */
export interface SessionState {
  /** Signer of the session cookie. */
  readonly signer: CookieSigner
  /** Store where the sessions are persisted. */
  readonly store: SessionStore<SessionData>
  /** Name of the session cookie. */
  readonly cookieName: string
  /** Attributes of the session cookie. */
  readonly cookie: Readonly<SessionCookieOptions>
  /** Inactivity expiration (s). */
  readonly idleTimeout: number
  /** Absolute expiration (s). */
  readonly absoluteTimeout: number
  /** Renews the cookie on every response. */
  readonly rolling: boolean
  /** Persists new unmodified sessions. */
  readonly saveUninitialized: boolean
  /** Persists the session even on error responses. */
  readonly saveOnError: boolean
  /** Generates a new session ID. */
  readonly generateId: () => string
  /** Validates the format of a session ID. */
  readonly validateId: (id: string) => boolean
}

/**
 * Persistence bookkeeping of a request (outside the public `Session` API).
 * @internal
 */
export interface Meta {
  /** Resolved app config. */
  readonly state: SessionState
  /** IDs to remove from the store (expired, regenerate, destroy). */
  readonly stale: string[]
  /** This request brought a session cookie. */
  hadCookie: boolean
  /** The session ID was rotated in this request. */
  rotated: boolean
  /**
   * Persistence already ran: the adapter error path (a `send` that throws)
   * re-runs every `onSend`, including the `final` ones, over the fallback 500.
   */
  done: boolean
  /** `Set-Cookie` line decided by the persistence; applied to each final response. */
  line?: string
  /** Last response that got `line` (avoids duplicating it when the final hook re-runs). */
  appliedTo?: AsterResponse
}

/**
 * Session state in `request.locals.session` (see `types/asterflow.d.ts`).
 * @internal
 */
export type SessionLocals = Meta & { readonly session: Promise<Session<SessionData>> }
