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

const states = new WeakMap<object, CsrfAppState>()
const cookies = new WeakMap<object, string>()

/** Binds the config (and the app logger, for runtime warnings) to the compiled prototypes. */
export function install(settings: ResolvedCsrfSettings, logger: CsrfWarnLogger, ...prototypes: object[]): void {
  const state: CsrfAppState = { settings, logger }
  for (const prototype of prototypes) states.set(prototype, state)
}

/** Record (config + logger) of the app that created `target`, or `undefined` outside an app with the plugin. */
export function record(target: object): CsrfAppState | undefined {
  for (let proto = Object.getPrototypeOf(target) as object | null; proto; proto = Object.getPrototypeOf(proto) as object | null) {
    const state = states.get(proto)
    if (state) return state
  }
  return undefined
}

/** Config of the app that created `target`, or `undefined` outside an app with the plugin. */
export function state(target: object): ResolvedCsrfSettings | undefined {
  return record(target)?.settings
}

export function requireRecord(target: object): CsrfAppState {
  const found = record(target)
  if (!found) throw new CsrfError('This request was not created by an app with the csrf plugin', 'STATE_MISSING')
  return found
}

export function require(target: object): ResolvedCsrfSettings {
  return requireRecord(target).settings
}

export function cookie(response: object): string | undefined {
  return cookies.get(response)
}

export function setCookie(response: object, line: string): void {
  cookies.set(response, line)
}
