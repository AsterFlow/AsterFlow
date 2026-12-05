import type { AnyAsterRequest } from '@asterflow/request'
import { parseCookie } from 'cookie'
import type { CookieConfig, CookieLocals, UnsignResult } from '../types/cookie'
import type { ResolvedCookieState } from '../types/cookieState'
import type { CookieLine } from '../types/cookieStore'
import { DEFAULT_COOKIE_OPTIONS, merge } from './cookieDefaults'
import { CookieError } from './CookieError'
import { CookieSigner } from './CookieSigner'

/**
 * Mixin state: per app (prototypes of the compiled classes), per
 * request (`request.locals.cookie`) and per response (WeakMap: the `Response`
 * has no `locals`; coreRequest `response.locals` in .handoff/plugin-cookie.md).
 *
 * @internal Used only by the mixins and the `cookiePlugin`; not exported by the package.
 */
export class CookieStore {
  /** State of each app, bound to the prototypes of its compiled classes. */
  static readonly #states = new WeakMap<object, ResolvedCookieState>()
  /** `Set-Cookie` lines of the plugin per response, keyed by name + domain + path. */
  static readonly #lines = new WeakMap<object, Map<string, CookieLine>>()

  /**
   * Validates the secrets (fails on `listen()`, not on the first request), merges
   * the defaults and binds the state to the given prototypes. It stays out of the
   * exported `CookieState`: code outside the package cannot swap an app's signer.
   * An already bound prototype is rejected (`STATE_BOUND`), so not even a second
   * internal call overwrites the state of an app.
   */
  static install(config: CookieConfig, ...prototypes: object[]): ResolvedCookieState {
    if (prototypes.some((prototype) => CookieStore.#states.has(prototype))) {
      throw new CookieError('Cookie state is already bound to this class', 'STATE_BOUND')
    }
    const state: ResolvedCookieState = Object.freeze({
      signer: config.secrets === undefined ? undefined : new CookieSigner(config.secrets, config),
      defaults: Object.freeze(merge(DEFAULT_COOKIE_OPTIONS, config.defaults))
    })
    for (const prototype of prototypes) CookieStore.#states.set(prototype, state)
    return state
  }

  /**
   * State already bound to `request` (the prototype of the app's compiled request
   * class) or, on the first call, `install` with `config`. Idempotent: the plugin
   * hook and `CookieState.for` (other plugins) can run in any order.
   */
  static bind(config: CookieConfig, request: object, response: object): ResolvedCookieState {
    return CookieStore.#states.get(request) ?? CookieStore.install(config, request, response)
  }

  /** State of the app that created `target` (walks the prototype chain; subclasses see it too). */
  static state(target: object): ResolvedCookieState | undefined {
    for (let proto = Object.getPrototypeOf(target) as object | null; proto; proto = Object.getPrototypeOf(proto) as object | null) {
      const state = CookieStore.#states.get(proto)
      if (state) return state
    }
    return undefined
  }

  /** Raw cookies of `request`, parsed once per request (frozen; `cookie` never yields `undefined` values). */
  static raw(request: AnyAsterRequest): Readonly<Record<string, string>> {
    const locals = CookieStore.#locals(request)
    if (locals.raw) return locals.raw
    // Raw Node/HTTP2 headers may hand a list: joined with `; `, like Node does.
    const header = request.getHeaders().cookie as string | string[] | undefined
    locals.raw = Object.freeze(Object.assign(Object.create(null) as Record<string, string>, parseCookie([header ?? ''].flat().join('; '))))
    return locals.raw
  }

  /**
   * Per-request cached `unsign`. `signer` (or the function that resolves it) is only
   * used when the name is not cached yet: a cached result implies
   * the signer already existed, and resolving the app one walks the prototype chain.
   */
  static unsign(request: AnyAsterRequest, name: string, signer: CookieSigner | (() => CookieSigner)): UnsignResult | undefined {
    const locals = CookieStore.#locals(request)
    const cache = locals.unsigned ??= new Map()
    if (cache.has(name)) return cache.get(name)
    // Resolves before looking at the header: without `secrets` it throws `SECRET_MISSING` even with the cookie absent.
    const resolved = typeof signer === 'function' ? signer() : signer
    const raw = CookieStore.raw(request)[name]
    const result = raw === undefined ? undefined : resolved.unsign(name, raw)
    cache.set(name, result)
    return result
  }

  /** Pending `Set-Cookie` lines of `response` (created on first use). */
  static lines(response: object): Map<string, CookieLine> {
    let lines = CookieStore.#lines.get(response)
    if (!lines) {
      lines = new Map()
      CookieStore.#lines.set(response, lines)
    }
    return lines
  }

  /** Lines already registered (without creating the map), in registration order. */
  static peekLines(response: object): CookieLine[] {
    return [...CookieStore.#lines.get(response)?.values() ?? []]
  }

  /** Plugin state in `request.locals.cookie` (created on first use). */
  static #locals(request: AnyAsterRequest): CookieLocals {
    return request.locals.cookie ??= {}
  }
}
