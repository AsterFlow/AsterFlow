import { Mixin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import type { SessionData } from '../types/session'
import type { Session } from './Session'
import { SessionManager } from './SessionManager'

/** `request.session()`, adicionado por mixin uma vez por app. */
@Mixin.target(AsterRequest, { name: 'SessionRequest' })
export class SessionRequest extends Mixin.of(AsterRequest) {
  /** Carrega a sessão no primeiro uso (o store só é lido aqui); chamadas seguintes reaproveitam a mesma promise. */
  session(): Promise<Session<SessionData>> {
    return SessionManager.session(this)
  }
}
