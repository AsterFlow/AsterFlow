import { AsterRequest } from '@asterflow/request'
import { AsterResponse } from '@asterflow/response'
import type { AnyClass, FrameworkClassName } from '../types/mixin'

/**
 * Names shared by every copy of the request and response classes. An app loaded as ESM and a
 * plugin loaded as CommonJS hold two `AsterResponse` classes; each copy of this package names
 * its own, so a mixin of one reaches the other.
 *
 * @internal
 */
export class FrameworkClasses {
  static readonly #classes: Readonly<Record<FrameworkClassName, AnyClass>> = { AsterRequest, AsterResponse }

  /**
   * @param target - Target of a mixin.
   * @returns The shared name, or `undefined` for any other class.
   */
  static nameOf(target: AnyClass): FrameworkClassName | undefined {
    if (target === AsterResponse) return 'AsterResponse'
    return target === AsterRequest ? 'AsterRequest' : undefined
  }

  /**
   * @param mixin - Mixin, possibly created by another copy of this package.
   * @returns The class it rewrites in this copy.
   */
  static resolve(mixin: { readonly target: AnyClass, readonly targetName?: FrameworkClassName }): AnyClass {
    return mixin.targetName ? FrameworkClasses.#classes[mixin.targetName] : mixin.target
  }
}
