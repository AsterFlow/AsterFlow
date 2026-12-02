import type { AnyAsterRequest } from '@asterflow/request'
import type { CsrfSessionStore } from '../types/csrf'

/**
 * Structural session detection, so the plugin does not depend on `@asterflow/session`:
 * either `request.session()` (that plugin, which loads the session on demand) or an
 * object with `get`/`set` at `request.session`.
 *
 * @internal
 */
export class CsrfSession {
  static isStore(value: unknown): value is CsrfSessionStore {
    return typeof value === 'object' && value !== null
      && 'get' in value && typeof value.get === 'function'
      && 'set' in value && typeof value.set === 'function'
  }

  /** Whether the requests of an app (`prototype` of its compiled class) load sessions with `request.session()`. */
  static isInstalled(prototype: object): boolean {
    return 'session' in prototype && typeof prototype.session === 'function'
  }

  /** Session of the request, if there is one. */
  static async detect(this: void, request: AnyAsterRequest): Promise<CsrfSessionStore | undefined> {
    const member: unknown = 'session' in request ? request.session : undefined
    const session: unknown = typeof member === 'function' ? await member.call(request) : member
    return CsrfSession.isStore(session) ? session : undefined
  }

  /**
   * Identifier the double-submit tokens are bound to by default. It follows
   * `session.regenerate()`. A session that will not be saved gets a new ID on every
   * request, so an anonymous visitor has no identifier until something is written to it.
   */
  static async id(this: void, request: AnyAsterRequest): Promise<string | undefined> {
    const session = await CsrfSession.detect(request)
    return session && session.isPersistent !== false ? session.id : undefined
  }
}
