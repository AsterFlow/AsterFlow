/** Log level accepted by `Logger` (`debug` only prints when `DEBUG` enables the scope). */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

/** Extra fields attached to a log line (printed as `key: value`). */
export type LogDetails = Record<string, unknown>
