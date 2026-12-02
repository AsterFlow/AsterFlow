import type { AuthFailureCode } from './auth'

/** No credential for this strategy in the request: try the next one. */
export interface AuthSkip {
  /** Strategy skipped. */
  status: 'skip'
}

/** Credential present and valid. Without `roles`/`scopes`, the guard uses `user.roles`/`user.scopes` if they are arrays. */
export interface AuthPass<User> {
  /** Successful authentication. */
  status: 'success'
  /** Authenticated user. */
  user: User
  /** Roles of the user (override `user.roles`). */
  roles?: readonly string[]
  /** Scopes of the user (override `user.scopes`). */
  scopes?: readonly string[]
}

/** Credential present and rejected. `cause` only goes to the log, never to the response. */
export interface AuthFail {
  /** Rejected authentication. */
  status: 'fail'
  /** Failure code (see AuthFailureCode). */
  code: AuthFailureCode
  /** Internal cause of the failure; only goes to the log. */
  cause?: unknown
}

/** Result of `AuthStrategy.authenticate`: skipped, success or failure. */
export type AuthOutcome<User> = AuthSkip | AuthPass<User> | AuthFail
