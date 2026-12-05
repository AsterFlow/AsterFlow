import { AsterRequest } from '@asterflow/request'
import { AsterResponse } from '@asterflow/response'
import type { CookieConfig } from '../types/cookie'
import type { CookieStateHost, ResolvedCookieState } from '../types/cookieState'
import { CookieError } from './CookieError'
import type { CookieSigner } from './CookieSigner'
import * as CookieStore from './CookieStore'

/**
 * Read-only view of the per-app state the mixins use. `beforeInitialize` binds it to the
 * prototypes of the app's compiled classes; the lookup walks the prototype chain, so
 * subclasses see it too. Writing (`install`) lives in the internal `CookieStore`.
 */

/** Name of the `cookiePlugin` (the same as `Plugin.create({ name })`). */
export const PLUGIN_NAME = 'cookie'

/**
 * State of `app` for other plugins (e.g. `@asterflow/session` reuses the signer and the
 * defaults), or `undefined` without the `cookiePlugin`. Call it from `beforeInitialize`: the
 * state is resolved here with the plugin config if its hook has not run yet.
 */
function resolve(app: CookieStateHost): ResolvedCookieState | undefined {
  const config = app.plugin(PLUGIN_NAME) as Partial<Record<keyof CookieConfig, unknown>> | undefined
  // `plugin(name)` is untyped: an object with coherent `secrets`/`defaults` is enough (every field is optional).
  if (typeof config !== 'object' || config === null) return undefined
  const { secrets, defaults } = config
  if (!(secrets === undefined || typeof secrets === 'string' || Array.isArray(secrets))) return undefined
  if (!(defaults === undefined || (typeof defaults === 'object' && defaults !== null))) return undefined
  return CookieStore.bind(config as CookieConfig, app.classes.get(AsterRequest).prototype, app.classes.get(AsterResponse).prototype)
}
export { resolve as for }

/** State of the app that created `target`, or `undefined` for objects created outside an app. */
export const of = (target: object): ResolvedCookieState | undefined => CookieStore.state(target)

/** Signer of a resolved state; without `secrets` it throws `SECRET_MISSING`. */
export function requireSigner(state: ResolvedCookieState | undefined): CookieSigner {
  if (!state?.signer) throw new CookieError('Signed cookies require `secrets` in the cookie plugin config', 'SECRET_MISSING')
  return state.signer
}

/** Signer of the app of `target`; without `secrets` it throws `SECRET_MISSING`. */
export const signer = (target: object): CookieSigner => requireSigner(of(target))
