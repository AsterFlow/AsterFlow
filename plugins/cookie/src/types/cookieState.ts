import type { ClassRegistry } from '@asterflow/plugin'
import type { CookieSigner } from '../controllers/CookieSigner'
import type { CookieOptions } from './cookie'

/** Resolved config of an app: the signer (if there are secrets) and the default attributes. */
export interface ResolvedCookieState {
  /** Present when the plugin received `secrets`. */
  readonly signer?: CookieSigner
  /** Default attributes merged into each `response.cookie`. */
  readonly defaults: Readonly<CookieOptions>
}

/** The minimum of an AsterFlow app that `CookieState.for` uses (`app.classes` and `app.plugin(name)`). */
export interface CookieStateHost {
  /** Registry of the app's compiled classes. */
  readonly classes: ClassRegistry
  /** Context of a registered plugin, by name. */
  plugin(name: string): Record<string, unknown> | undefined
}
