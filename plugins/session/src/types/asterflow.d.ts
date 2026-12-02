import type { Session } from '../controllers/Session'
import type { SessionLocals } from './sessionManager'
import type { SessionData } from './session'

declare module '@asterflow/request' {
  interface AsterRequest {
    /** Session of the request (lazy, memoized). Only exists in apps with the `sessionPlugin`. */
    session(): Promise<Session<SessionData>>
  }
  interface RequestLocals {
    /** Per-request state of the `sessionPlugin` (created on the first `request.session()`). */
    session?: SessionLocals
  }
}
