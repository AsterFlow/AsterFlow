import type { LogDetails, LogLevel } from '../types/logger'

/**
 * AsterFlow logger (exported by `asterflow`).
 *
 * One instance lives in the core (`new AsterFlow({ logger })`, default `new Logger()`)
 * and the other packages receive children of it through `child()`: adapter →
 * `asterflow:adapter`, plugin `multipart` → `asterflow:multipart`.
 *
 * To customize it, extend the class and override the `protected` methods
 * (`write`, `format`, `print`, `describeError`, `shouldLog`). `child()` keeps
 * the subclass; when the subclass constructor takes other parameters, also
 * override `createChild()`.
 *
 * - `debug` only prints when `DEBUG` enables the scope:
 *   `DEBUG=true` | `DEBUG=*` | `DEBUG=asterflow` | `DEBUG=asterflow:*` | `DEBUG=asterflow:multipart,asterflow:fs`
 * - ANSI colors are off with `NO_COLOR` or outside a TTY (`FORCE_COLOR` forces them).
 *
 * @example
 * ```ts
 * const logger = new Logger('multipart') // [asterflow:multipart]
 * logger.child('parser').debug('chunk', { size: 1024 })
 * ```
 */
export class Logger {
  /** Root scope of every logger. */
  static readonly ROOT = 'asterflow'

  /** ANSI sequences used by `paint()`. */
  protected static readonly ANSI = { reset: '\x1b[0m', gray: '\x1b[90m' }
  /** Color of the scope tag per level. */
  protected static readonly COLORS: Record<LogLevel, string> = { debug: '\x1b[34m', info: '\x1b[36m', warn: '\x1b[33m', error: '\x1b[31m' }
  /** Console method used per level. */
  protected static readonly SINKS: Record<LogLevel, 'log' | 'warn' | 'error'> = { debug: 'log', info: 'log', warn: 'warn', error: 'error' }

  /** Full scope, e.g. `asterflow:multipart`. */
  readonly scope: string

  /**
   * @param scope - Scope under `asterflow` (`new Logger('multipart')` → `[asterflow:multipart]`);
   * omitted, the scope is `asterflow`.
   */
  constructor(scope?: string) {
    const root = Logger.ROOT
    this.scope = !scope || scope === root ? root : scope.startsWith(`${root}:`) ? scope : `${root}:${scope}`
  }

  /**
   * Reads `DEBUG` at call time (so it can be switched on/off at runtime and in tests).
   *
   * @param scope - Full scope.
   * @returns `true` when some `DEBUG` pattern enables `scope`.
   */
  static isDebugEnabled(scope: string): boolean {
    const raw = process.env.DEBUG?.trim()
    if (!raw) return false
    for (const pattern of raw.split(/[\s,]+/)) {
      if (Logger.#matchesPattern(scope, pattern)) return true
    }
    return false
  }

  /**
   * @param scope - Full scope.
   * @param pattern - One `DEBUG` entry (`true`, `1`, `*`, `name` or `name:*`).
   * @returns `true` when `pattern` enables `scope` (or one of its parents).
   */
  static #matchesPattern(scope: string, pattern: string): boolean {
    if (pattern === 'true' || pattern === '1' || pattern === '*') return true
    const prefix = pattern.endsWith(':*') ? pattern.slice(0, -2) : pattern
    return scope === prefix || scope.startsWith(`${prefix}:`)
  }

  /** `true` when `debug` is enabled for this scope. */
  get debugEnabled(): boolean {
    return Logger.isDebugEnabled(this.scope)
  }

  /**
   * Sub-scope of the same class: `asterflow:fs` → `asterflow:fs:codegen`.
   *
   * @param scope - Child scope name.
   * @returns A logger of the same class.
   */
  child(scope: string): this {
    return this.createChild(`${this.scope}:${scope}`)
  }

  /**
   * Logs at `debug` level (printed only when `DEBUG` enables the scope).
   *
   * @param message - Log line.
   * @param details - Extra fields.
   */
  debug(message: string, details?: LogDetails): void {
    this.write('debug', message, details)
  }

  /**
   * Logs at `info` level.
   *
   * @param message - Log line.
   * @param details - Extra fields.
   */
  info(message: string, details?: LogDetails): void {
    this.write('info', message, details)
  }

  /**
   * Logs at `warn` level.
   *
   * @param message - Log line.
   * @param details - Extra fields.
   */
  warn(message: string, details?: LogDetails): void {
    this.write('warn', message, details)
  }

  /**
   * Logs at `error` level.
   *
   * @param message - Log line.
   * @param error - An `Error` (message/code/stack are shown) or any value.
   * @param details - Extra fields.
   */
  error(message: string, error?: unknown, details?: LogDetails): void {
    this.write('error', message, error === undefined ? details : { ...this.describeError(error), ...details })
  }

  /**
   * Instantiates the child. Override it when the subclass constructor has another signature.
   *
   * @param scope - Full scope of the child.
   * @returns The child logger.
   */
  protected createChild(scope: string): this {
    // `this.constructor` is typed as `Function`; at runtime it is the (sub)class of
    // this instance, whose constructor takes `(scope?)` unless `createChild` is
    // overridden (the documented contract). Hence the cast to a `this` constructor.
    const Ctor = this.constructor as new (scope?: string) => this
    return new Ctor(scope)
  }

  /**
   * Level filter; by default only `debug` depends on `DEBUG`.
   *
   * @param level - Log level.
   * @returns `true` when the line must be printed.
   */
  protected shouldLog(level: LogLevel): boolean {
    return level !== 'debug' || this.debugEnabled
  }

  /**
   * Output pipeline: filters, formats and prints.
   *
   * @param level - Log level.
   * @param message - Log line.
   * @param details - Extra fields (`undefined` values are dropped).
   */
  protected write(level: LogLevel, message: string, details?: LogDetails): void {
    if (!this.shouldLog(level)) return
    const entries = details ? Object.entries(details).filter(Logger.#isDefinedEntry) : []
    this.print(level, this.format(level, message), entries)
  }

  /**
   * @param entry - A `[key, value]` pair of the details.
   * @returns `true` when the value is not `undefined`.
   */
  static #isDefinedEntry(entry: [string, unknown]): boolean {
    return entry[1] !== undefined
  }

  /**
   * Main line: `[scope] message`.
   *
   * @param level - Log level.
   * @param message - Log line.
   * @returns The formatted line.
   */
  protected format(level: LogLevel, message: string): string {
    return `${this.paint(Logger.COLORS[level], `[${this.scope}]`)} ${message}`
  }

  /**
   * Output sink (grouped console by default).
   *
   * @param level - Log level.
   * @param line - Formatted main line.
   * @param entries - Detail fields.
   */
  protected print(level: LogLevel, line: string, entries: [string, unknown][]): void {
    const sink = Logger.SINKS[level]
    console[sink](line)
    if (entries.length === 0) return
    console.group()
    for (const [key, value] of entries) console[sink](this.paint(Logger.ANSI.gray, `${key}:`), value)
    console.groupEnd()
  }

  /**
   * @param error - What was thrown.
   * @returns Log fields describing it (`Error`, `Code`, `Stack` outside production).
   */
  protected describeError(error: unknown): LogDetails {
    if (!(error instanceof Error)) return { Error: error }
    const details: LogDetails = { Error: error.message }
    if ('code' in error && error.code !== undefined) details.Code = error.code
    if (process.env.NODE_ENV !== 'production' && error.stack) details.Stack = error.stack.split('\n').slice(1).join('\n')
    return details
  }

  /**
   * @param color - ANSI color sequence.
   * @param text - Text to color.
   * @returns `text` colored, or unchanged with `NO_COLOR` / outside a TTY.
   */
  protected paint(color: string, text: string): string {
    if (process.env.NO_COLOR) return text
    if (!process.env.FORCE_COLOR && !process.stdout?.isTTY) return text
    return `${color}${text}${Logger.ANSI.reset}`
  }
}
