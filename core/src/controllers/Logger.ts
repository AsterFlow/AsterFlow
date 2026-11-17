/**
 * Logger do AsterFlow (exportado por `asterflow`).
 *
 * Uma instância vive no core (`new AsterFlow({ logger })`, padrão `new Logger()`)
 * e os demais pacotes recebem filhos dela via `child()`: adapter → `asterflow:adapter`,
 * plugin `multipart` → `asterflow:multipart`.
 *
 * Para customizar, estenda a classe e sobrescreva os métodos `protected`
 * (`write`, `format`, `print`, `describeError`, `shouldLog`). `child()` preserva
 * a subclasse; se o construtor da subclasse tiver outros parâmetros, sobrescreva
 * também `createChild()`.
 *
 * - `debug` só imprime quando `DEBUG` habilita o escopo:
 *   `DEBUG=true` | `DEBUG=*` | `DEBUG=asterflow` | `DEBUG=asterflow:*` | `DEBUG=asterflow:multipart,asterflow:fs`
 * - Cores ANSI desligadas com `NO_COLOR` ou fora de TTY (`FORCE_COLOR` força).
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogDetails = Record<string, unknown>

export class Logger {
  static readonly ROOT = 'asterflow'

  protected static readonly ANSI = { reset: '\x1b[0m', gray: '\x1b[90m' }
  protected static readonly COLORS: Record<LogLevel, string> = { debug: '\x1b[34m', info: '\x1b[36m', warn: '\x1b[33m', error: '\x1b[31m' }
  protected static readonly SINKS: Record<LogLevel, 'log' | 'warn' | 'error'> = { debug: 'log', info: 'log', warn: 'warn', error: 'error' }

  /** Escopo completo, ex.: `asterflow:multipart`. */
  readonly scope: string

  /** `new Logger('multipart')` → `[asterflow:multipart]`; sem argumento usa `asterflow`. */
  constructor(scope?: string) {
    const root = Logger.ROOT
    this.scope = !scope || scope === root ? root : scope.startsWith(`${root}:`) ? scope : `${root}:${scope}`
  }

  /** Avalia `DEBUG` no momento da chamada (permite ligar/desligar em runtime e testes). */
  static isDebugEnabled(scope: string): boolean {
    const raw = process.env.DEBUG?.trim()
    if (!raw) return false
    return raw.split(/[\s,]+/).some((pattern) => {
      if (pattern === 'true' || pattern === '1' || pattern === '*') return true
      const prefix = pattern.endsWith(':*') ? pattern.slice(0, -2) : pattern
      return scope === prefix || scope.startsWith(`${prefix}:`)
    })
  }

  /** `true` se `debug` está habilitado para este escopo. */
  get debugEnabled(): boolean {
    return Logger.isDebugEnabled(this.scope)
  }

  /** Sub-escopo da mesma classe: `asterflow:fs` → `asterflow:fs:codegen`. */
  child(scope: string): this {
    return this.createChild(`${this.scope}:${scope}`)
  }

  debug(message: string, details?: LogDetails): void {
    this.write('debug', message, details)
  }

  info(message: string, details?: LogDetails): void {
    this.write('info', message, details)
  }

  warn(message: string, details?: LogDetails): void {
    this.write('warn', message, details)
  }

  /** `error` pode ser um `Error` (mostra message/code/stack) ou qualquer valor. */
  error(message: string, error?: unknown, details?: LogDetails): void {
    this.write('error', message, error === undefined ? details : { ...this.describeError(error), ...details })
  }

  /** Instancia o filho. Sobrescreva se o construtor da subclasse tiver outra assinatura. */
  protected createChild(scope: string): this {
    const Ctor = this.constructor as new (scope?: string) => this
    return new Ctor(scope)
  }

  /** Filtro de nível; por padrão só `debug` depende de `DEBUG`. */
  protected shouldLog(level: LogLevel): boolean {
    return level !== 'debug' || this.debugEnabled
  }

  /** Pipeline de saída: filtra, formata e imprime. */
  protected write(level: LogLevel, message: string, details?: LogDetails): void {
    if (!this.shouldLog(level)) return
    const entries = details ? Object.entries(details).filter(([, value]) => value !== undefined) : []
    this.print(level, this.format(level, message), entries)
  }

  /** Linha principal: `[scope] message`. */
  protected format(level: LogLevel, message: string): string {
    return `${this.paint(Logger.COLORS[level], `[${this.scope}]`)} ${message}`
  }

  /** Destino da saída (console agrupado por padrão). */
  protected print(level: LogLevel, line: string, entries: [string, unknown][]): void {
    const sink = Logger.SINKS[level]
    console[sink](line)
    if (entries.length === 0) return
    console.group()
    for (const [key, value] of entries) console[sink](this.paint(Logger.ANSI.gray, `${key}:`), value)
    console.groupEnd()
  }

  protected describeError(error: unknown): LogDetails {
    if (!(error instanceof Error)) return { Error: error }
    const details: LogDetails = { Error: error.message }
    if ('code' in error && error.code !== undefined) details.Code = error.code
    if (process.env.NODE_ENV !== 'production' && error.stack) details.Stack = error.stack.split('\n').slice(1).join('\n')
    return details
  }

  protected paint(color: string, text: string): string {
    if (process.env.NO_COLOR) return text
    if (!process.env.FORCE_COLOR && !process.stdout?.isTTY) return text
    return `${color}${text}${Logger.ANSI.reset}`
  }
}
