import { assertKnownOptions } from '@asterflow/plugin'
import type { ProxyOptions, ProxyTarget } from '../types/proxy'

/** Longest delay of `setTimeout`; a longer one fires at once. */
const MAX_DELAY = 2_147_483_647
const OPTION_NAMES: readonly (keyof ProxyOptions)[] = [
  'rewrite', 'stripPrefix', 'changeOrigin', 'xForwarded', 'trustForwarded', 'forwarded', 'via', 'timeout', 'proxyTimeout',
  'maxBodyBytes', 'rewriteRequestHeaders', 'rewriteResponseHeaders', 'rewriteLocation', 'allowedHosts', 'allowAnyHost', 'transport'
]
const TARGET_NAMES: readonly (keyof ProxyTarget)[] = ['target', ...OPTION_NAMES]
const FLAGS = ['stripPrefix', 'changeOrigin', 'xForwarded', 'trustForwarded', 'forwarded', 'rewriteLocation', 'allowAnyHost'] as const
const TRANSPORTS: readonly unknown[] = ['auto', 'fetch', 'node']

/**
 * Validation of the plugin options at `listen()` (internal, not exported by the package).
 * Every message starts with the option path (`http-proxy: routes["/api"]`).
 */
export class ProxyValidation {
  /** Names accepted by `app.use(httpProxyPlugin, {...})`. */
  static config(config: object): void {
    assertKnownOptions('http-proxy', config, ['routes', 'defaults'])
  }

  /** Refuses route patterns: they would be compared as text and never match. */
  static prefix(prefix: string): void {
    if (!/[*:]/.test(prefix)) return
    const fixed = prefix.replace(/(^|\/)[^/]*[*:].*$/, '') || '/'
    throw new TypeError(`http-proxy: invalid prefix "${prefix}" in routes: a prefix already covers everything below it, use "${fixed}". For a pattern, declare a route with .proxy()`)
  }

  /** Names and values of the options of a target, or of `defaults`. */
  static options(where: string, options: ProxyOptions, kind: 'target' | 'defaults'): void {
    assertKnownOptions(where, options, kind === 'target' ? TARGET_NAMES : OPTION_NAMES)
    for (const name of ['timeout', 'proxyTimeout'] as const) {
      const value = options[name]
      if (value === undefined || (typeof value === 'number' && value >= 0 && value <= MAX_DELAY)) continue
      throw new TypeError(`${where}: ${name} must be a number of milliseconds between 0 (off) and ${MAX_DELAY} (received ${ProxyValidation.#show(value)})`)
    }
    const { maxBodyBytes, transport, via } = options
    if (maxBodyBytes !== undefined && maxBodyBytes !== Infinity && !(Number.isInteger(maxBodyBytes) && maxBodyBytes >= 0)) {
      throw new TypeError(`${where}: maxBodyBytes must be an integer >= 0 or Infinity (received ${ProxyValidation.#show(maxBodyBytes)})`)
    }
    if (transport !== undefined && !TRANSPORTS.includes(transport)) {
      throw new TypeError(`${where}: transport must be 'auto', 'fetch' or 'node' (received ${ProxyValidation.#show(transport)})`)
    }
    if (via !== undefined && typeof via !== 'string') throw new TypeError(`${where}: via must be a string (received ${ProxyValidation.#show(via)})`)
    for (const name of FLAGS) {
      if (options[name] !== undefined && typeof options[name] !== 'boolean') throw new TypeError(`${where}: ${name} must be a boolean (received ${ProxyValidation.#show(options[name])})`)
    }
  }

  /** Text is quoted, so that `"5000"` and `5000` can be told apart. */
  static #show(value: unknown): string {
    return typeof value === 'string' ? JSON.stringify(value) : String(value)
  }
}
