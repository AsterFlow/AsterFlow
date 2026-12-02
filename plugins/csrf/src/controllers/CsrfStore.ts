import type { ResolvedCsrfSettings } from '../types/csrfSettings'
import type { CsrfAppState, CsrfWarnLogger } from '../types/csrfStore'
import { CsrfError } from './CsrfError'

/**
 * State outside the instances (WeakMaps): config per app (on the prototypes of the
 * compiled classes, like `CookieStore`) and the pending `Set-Cookie` line
 * of each response. The response and the request token live in `request.locals`.
 *
 * @internal Not exported by the package.
 */
export class CsrfStore {
  static readonly #states = new WeakMap<object, CsrfAppState>()
  static readonly #cookies = new WeakMap<object, string>()

  /** Binds the config (and the app logger, for runtime warnings) to the compiled prototypes. */
  static install(settings: ResolvedCsrfSettings, logger: CsrfWarnLogger, ...prototypes: object[]): void {
    const state: CsrfAppState = { settings, logger }
    for (const prototype of prototypes) CsrfStore.#states.set(prototype, state)
  }

  /** Record (config + logger) of the app that created `target`, or `undefined` outside an app with the plugin. */
  static record(target: object): CsrfAppState | undefined {
    for (let proto = Object.getPrototypeOf(target) as object | null; proto; proto = Object.getPrototypeOf(proto) as object | null) {
      const state = CsrfStore.#states.get(proto)
      if (state) return state
    }
    return undefined
  }

  /** Config of the app that created `target`, or `undefined` outside an app with the plugin. */
  static state(target: object): ResolvedCsrfSettings | undefined {
    return CsrfStore.record(target)?.settings
  }

  static requireRecord(target: object): CsrfAppState {
    const record = CsrfStore.record(target)
    if (!record) throw new CsrfError('This request was not created by an app with the csrf plugin', 'STATE_MISSING')
    return record
  }

  static require(target: object): ResolvedCsrfSettings {
    return CsrfStore.requireRecord(target).settings
  }

  static cookie(response: object): string | undefined {
    return CsrfStore.#cookies.get(response)
  }

  static setCookie(response: object, line: string): void {
    CsrfStore.#cookies.set(response, line)
  }
}
