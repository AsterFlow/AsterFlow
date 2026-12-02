import { assertKnownOptions } from '@asterflow/plugin'
import type { AnyWebSocketRouteOptions, WebSocketConfig, WebSocketOriginPolicy } from '../types/websocket'
import { DEFAULT_CONFIG } from './websocketConfig'

/** Longest delay of `setTimeout`; a longer one fires at once. */
const MAX_DELAY = 2_147_483_647
/** Longest `idleTimeout` `Bun.serve` accepts, in seconds. */
const MAX_IDLE = 960
const ROUTE_OPTIONS: readonly (keyof AnyWebSocketRouteOptions)[] = ['schema', 'origins', 'maxPayload', 'upgrade', 'open', 'message', 'close', 'error', 'drain']
const ROUTE_HOOKS = ['upgrade', 'open', 'message', 'close', 'error', 'drain'] as const
const ROUTE_ALIASES: Readonly<Record<string, string>> = {
  onUpgrade: 'upgrade', onOpen: 'open', onMessage: 'message', onClose: 'close', onError: 'error', onDrain: 'drain', origin: 'origins'
}

/**
 * Validation of the plugin options at `listen()` and of the `.ws()` options when the
 * route is declared (internal, not exported by the package).
 */
export class WebSocketValidation {
  /** @throws {TypeError} Naming the option, what it accepts and what it received. */
  static config(config: WebSocketConfig): void {
    const where = 'websocket'
    assertKnownOptions(where, config, Object.keys(DEFAULT_CONFIG), { origin: 'origins' })
    WebSocketValidation.#origins(where, config.origins)
    WebSocketValidation.#integer(where, 'maxPayload', config.maxPayload, 1)
    WebSocketValidation.#integer(where, 'heartbeatInterval', config.heartbeatInterval, 0, MAX_DELAY)
    WebSocketValidation.#integer(where, 'closeTimeout', config.closeTimeout, 0, MAX_DELAY)
    WebSocketValidation.#integer(where, 'idleTimeout', config.idleTimeout, 0, MAX_IDLE)
    for (const name of ['maxBufferedAmount', 'maxQueuedMessages', 'maxQueuedBytes'] as const) {
      if (config[name] !== Infinity) WebSocketValidation.#integer(where, name, config[name], 0, undefined, ' or Infinity')
    }
    for (const name of ['allowMissingOrigin', 'trustProxy', 'perMessageDeflate'] as const) {
      if (typeof config[name] !== 'boolean') throw new TypeError(`${where}: ${name} must be a boolean (received ${WebSocketValidation.#show(config[name])})`)
    }
    WebSocketValidation.#oneOf(where, 'backpressure', config.backpressure, ['drop', 'close'])
    WebSocketValidation.#oneOf(where, 'invalidMessage', config.invalidMessage, ['close', 'error'])
    const protocols: unknown = config.protocols
    if (protocols !== undefined && !(Array.isArray(protocols) && protocols.every((protocol) => typeof protocol === 'string'))) {
      throw new TypeError(`${where}: protocols must be an array of strings (received ${WebSocketValidation.#show(protocols)})`)
    }
  }

  /** @throws {TypeError} Like `config`, with messages that start with `websocket: .ws()`. */
  static route(options: AnyWebSocketRouteOptions): void {
    const where = 'websocket: .ws()'
    assertKnownOptions(where, options, ROUTE_OPTIONS, ROUTE_ALIASES)
    WebSocketValidation.#origins(where, options.origins)
    if (options.maxPayload !== undefined) WebSocketValidation.#integer(where, 'maxPayload', options.maxPayload, 1)
    for (const hook of ROUTE_HOOKS) {
      if (options[hook] !== undefined && typeof options[hook] !== 'function') throw new TypeError(`${where}: ${hook} must be a function (received ${WebSocketValidation.#show(options[hook])})`)
    }
  }

  static #origins(where: string, policy: WebSocketOriginPolicy | undefined): void {
    if (policy === undefined || typeof policy === 'function') return
    if (!Array.isArray(policy)) {
      throw new TypeError(`${where}: origins must be an array of origins or a function (received ${WebSocketValidation.#show(policy)}). To accept every origin use origins: () => true`)
    }
    for (const origin of policy as readonly unknown[]) {
      if (origin === '*') throw new TypeError(`${where}: origins does not support "*". To accept every origin use origins: () => true`)
      if (origin !== 'null' && !WebSocketValidation.#isOrigin(origin)) {
        throw new TypeError(`${where}: invalid origin ${WebSocketValidation.#show(origin)} in origins; expected a serialized origin such as "https://example.com"`)
      }
    }
  }

  /** `scheme://host[:port]`, as browsers send it: the page has an `http(s)` origin, never `ws(s)`. */
  static #isOrigin(value: unknown): boolean {
    return typeof value === 'string' && /^(?!wss?:)[a-z][a-z0-9+.-]*:\/\/[^/?#@\s]+\/?$/i.test(value) && URL.canParse(value)
  }

  static #integer(where: string, name: string, value: unknown, min: number, max?: number, also = ''): void {
    if (Number.isSafeInteger(value) && (value as number) >= min && (max === undefined || (value as number) <= max)) return
    const range = max === undefined ? `>= ${min}${also}` : `between ${min} and ${max}`
    throw new TypeError(`${where}: ${name} must be an integer ${range} (received ${WebSocketValidation.#show(value)})`)
  }

  static #oneOf(where: string, name: string, value: unknown, allowed: readonly string[]): void {
    if (allowed.includes(value as string)) return
    throw new TypeError(`${where}: ${name} must be ${allowed.map((item) => `'${item}'`).join(' or ')} (received ${WebSocketValidation.#show(value)})`)
  }

  /** Text is quoted, so that `"1024"` and `1024` can be told apart. */
  static #show(value: unknown): string {
    return typeof value === 'string' ? JSON.stringify(value) : String(value)
  }
}
