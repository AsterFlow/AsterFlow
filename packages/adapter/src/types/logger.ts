/**
 * Logger the adapters write to. Structural: the `Logger` of `asterflow` satisfies
 * it, and so does any object with these three methods.
 */
export interface AdapterLogger {
  /**
   * @param message - Log line.
   * @param details - Extra fields.
   */
  debug(message: string, details?: Record<string, unknown>): void
  /**
   * @param message - Log line.
   * @param details - Extra fields.
   */
  warn(message: string, details?: Record<string, unknown>): void
  /**
   * @param message - Log line.
   * @param error - What was thrown.
   * @param details - Extra fields.
   */
  error(message: string, error?: unknown, details?: Record<string, unknown>): void
}
