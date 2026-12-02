import { AsterRequest } from '@asterflow/request'
import { AsterResponse } from '@asterflow/response'
import type { CookieConfig } from '../types/cookie'
import type { CookieStateHost, ResolvedCookieState } from '../types/cookieState'
import { CookieError } from './CookieError'
import type { CookieSigner } from './CookieSigner'
import { CookieStore } from './CookieStore'

/**
 * Per-app state that reaches the mixins. Mixins do not receive the plugin context,
 * so `beforeInitialize` binds the state to the prototypes of the app's compiled
 * classes (unique per app, since this plugin always applies mixins to
 * `AsterRequest` and `AsterResponse`). The lookup walks the prototype chain,
 * so subclasses also see the state.
 *
 * Read-only: `for`, `of`, `signer` and `requireSigner`. The writing (`install`)
 * lives in the internal `CookieStore`, which the package does not export.
 */
export class CookieState {
  /** Name of the `cookiePlugin` (the same as `Plugin.create({ name })`): single source for `for`. */
  static readonly PLUGIN_NAME = 'cookie'

  /**
   * State of `app` for other plugins (e.g. `@asterflow/session` reuses the signer
   * and the defaults). `undefined` if the `cookiePlugin` is not registered in the app.
   * Call it from `beforeInitialize` (mixins already compiled): if the `cookiePlugin`
   * hook has not run yet, the state is resolved here with its config
   * (the same the hook would use), so the registration order does not matter.
   */
  static for(app: CookieStateHost): ResolvedCookieState | undefined {
    const config = app.plugin(CookieState.PLUGIN_NAME)
    if (!CookieState.#isConfig(config)) return undefined
    return CookieStore.bind(config, app.classes.get(AsterRequest).prototype, app.classes.get(AsterResponse).prototype)
  }

  /**
   * Shape guard: the core types `plugin(name)` as a Record (coreRequest: typed lookup
   * `app.plugin(pluginInstance)`). Every field of `CookieConfig` is
   * optional, so being an object with coherent `secrets`/`defaults` is enough.
   */
  static #isConfig(value: unknown): value is CookieConfig {
    if (typeof value !== 'object' || value === null) return false
    const { secrets, defaults } = value as Partial<Record<keyof CookieConfig, unknown>>
    const secretsOk = secrets === undefined || typeof secrets === 'string' || Array.isArray(secrets)
    return secretsOk && (defaults === undefined || (typeof defaults === 'object' && defaults !== null))
  }

  /** State of the app that created `target`, or `undefined` for objects created outside an app. */
  static of(target: object): ResolvedCookieState | undefined {
    return CookieStore.state(target)
  }

  /** Signer of the app of `target`; without configured secrets it throws `SECRET_MISSING`. */
  static signer(target: object): CookieSigner {
    return CookieState.requireSigner(CookieState.of(target))
  }

  /**
   * Signer of an already resolved state (avoids repeating the prototype chain
   * lookup); without secrets it throws `SECRET_MISSING`.
   */
  static requireSigner(state: ResolvedCookieState | undefined): CookieSigner {
    if (!state?.signer) throw new CookieError('Signed cookies require `secrets` in the cookie plugin config', 'SECRET_MISSING')
    return state.signer
  }
}
