import type { AnySchema, SchemaIssue } from '@asterflow/router'

/** Result of `WebSocketMessage.parse`: the accepted data or the close code/reason. */
export type WebSocketParseResult =
  | { ok: true, data: unknown }
  | { ok: false, code: number, message: string, issues?: SchemaIssue[] }

/** Options of `WebSocketMessage.parse`. */
export interface WebSocketParseOptions {
  schema?: AnySchema
  maxPayload?: number
  /** Size in bytes already known by the transport (avoids measuring again). */
  size?: number
}
