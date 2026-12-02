import type { Request, RequestUrl } from '@asterflow/request'
import type { Runtime } from '@asterflow/adapter'

/** Handler args the lazy `url` is defined on. */
interface HandlerRequestArgs {
  /** Request whose `url` is exposed. */
  request: Request<Runtime>
}

/**
 * Lazy `url` of the route handler args.
 *
 * `request.url` parses the target on first read, which costs more than the rest
 * of the args together, and most handlers never read it. The property is own and
 * enumerable, so destructuring, `'url' in args` and `{ ...args }` behave as with a
 * plain value. One descriptor is shared by every request: no closure per call.
 */
export class HandlerUrl {
  static readonly #descriptor: PropertyDescriptor & ThisType<HandlerRequestArgs> = {
    configurable: true,
    enumerable: true,
    get() {
      return this.request.url
    },
    set(value: unknown) {
      Object.defineProperty(this, 'url', { value, configurable: true, enumerable: true, writable: true })
    }
  }

  /**
   * Defines `url` on the args (replacing a middleware context key of the same name).
   *
   * @typeParam Args - Handler args without `url`.
   * @param args - Args object, changed in place.
   * @returns The same object.
   */
  static define<Args extends HandlerRequestArgs>(args: Args): Args & { url: RequestUrl } {
    return Object.defineProperty(args, 'url', HandlerUrl.#descriptor) as Args & { url: RequestUrl }
  }
}
