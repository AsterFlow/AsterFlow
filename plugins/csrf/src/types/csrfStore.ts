import type { ResolvedCsrfSettings } from './csrfSettings'

/** Part of the logger used by the plugin. @internal */
export interface CsrfWarnLogger {
  /** Logs a warning. */
  warn(message: string): void
}

/** Double-submit token issued or reused in this request. @internal */
export interface CsrfIssuedToken {
  /** Token (unmasked). */
  readonly token: string
  /** Session identifier it is bound to; `undefined` when unbound. */
  readonly sessionId: string | undefined
  /** `csrfRotate({ sessionId })` chose the binding: `csrfToken()` keeps it. */
  readonly pinned: boolean
}

/** Single record per app: resolved config + logger. @internal */
export interface CsrfAppState {
  /** Resolved app config. */
  readonly settings: ResolvedCsrfSettings
  /** Plugin logger. */
  readonly logger: CsrfWarnLogger
}
