import type { Session } from '../controllers/Session'
import type { SessionLocals } from '../controllers/SessionManager'
import type { SessionData } from './session'

declare module '@asterflow/request' {
  interface AsterRequest {
    /** Sessão da requisição (lazy, memoizada). Existe só em apps com o `sessionPlugin`. */
    session(): Promise<Session<SessionData>>
  }
  interface RequestLocals {
    /** Estado por requisição do `sessionPlugin` (criado no primeiro `request.session()`). */
    session?: SessionLocals
  }
}
