import { Mixin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import type { SessionData } from '../types/session'
import type { Session } from './Session'
import { SessionManager } from './SessionManager'

/** `request.session()`, added by a mixin once per app. */
@Mixin.target(AsterRequest, { name: 'SessionRequest' })
export class SessionRequest extends Mixin.of(AsterRequest) {
  /** Loads the session on first use (the store is only read here); later calls reuse the same promise. */
  session(): Promise<Session<SessionData>> {
    return SessionManager.session(this)
  }
}
