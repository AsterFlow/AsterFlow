import type { CsrfSessionStore } from '../types/csrf'

/**
 * Detecção estrutural da sessão (modo `synchronizer`): qualquer objeto com
 * `get`/`set` em `request.session` serve, então o plugin não depende dos
 * internos de `@asterflow/session`.
 *
 * @internal
 */
export class CsrfSession {
  static isStore(value: unknown): value is CsrfSessionStore {
    return typeof value === 'object' && value !== null
      && 'get' in value && typeof value.get === 'function'
      && 'set' in value && typeof value.set === 'function'
  }

  /** `request.session` se tiver o formato de `CsrfSessionStore`. */
  static detect(this: void, request: object): CsrfSessionStore | undefined {
    const session: unknown = 'session' in request ? request.session : undefined
    return CsrfSession.isStore(session) ? session : undefined
  }
}
