import type { ResolvedCsrfSettings } from './CsrfSettings'
import { CsrfError } from './CsrfError'

/** Parte do logger usada pelo plugin. @internal */
export interface CsrfWarnLogger {
  warn(message: string): void
}

/** Registro único por app: config resolvida + logger. @internal */
export interface CsrfAppState {
  readonly settings: ResolvedCsrfSettings
  readonly logger: CsrfWarnLogger
}

/**
 * Estado fora das instâncias (WeakMaps): config por app (nos prototypes das
 * classes compiladas, como o `CookieStore`) e a linha `Set-Cookie` pendente
 * de cada resposta. Resposta e token da requisição ficam em `request.locals`.
 *
 * @internal Não exportado pelo pacote.
 */
export class CsrfStore {
  static readonly #states = new WeakMap<object, CsrfAppState>()
  static readonly #cookies = new WeakMap<object, string>()

  /** Liga a config (e o logger do app, para avisos em runtime) aos prototypes compilados. */
  static install(settings: ResolvedCsrfSettings, logger: CsrfWarnLogger, ...prototypes: object[]): void {
    const state: CsrfAppState = { settings, logger }
    for (const prototype of prototypes) CsrfStore.#states.set(prototype, state)
  }

  /** Registro (config + logger) do app que criou `target`, ou `undefined` fora de um app com o plugin. */
  static record(target: object): CsrfAppState | undefined {
    for (let proto = Object.getPrototypeOf(target) as object | null; proto; proto = Object.getPrototypeOf(proto) as object | null) {
      const state = CsrfStore.#states.get(proto)
      if (state) return state
    }
    return undefined
  }

  /** Config do app que criou `target`, ou `undefined` fora de um app com o plugin. */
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
