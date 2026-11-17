
/** Problema de validação simplificado enviado ao cliente (`invalidMessage: 'error'`). */
export interface WebSocketIssue {
  path: Array<string | number>
  message: string
}

export type WebSocketParseResult =
  | { ok: true, data: unknown }
  | { ok: false, code: number, message: string, issues?: WebSocketIssue[], cause?: unknown }

/** O que o parse usa de um schema (tsh `AbstractShape` e Zod cumprem). */
export interface WebSocketMessageSchema {
  parse(input: unknown): unknown
}

export interface WebSocketParseOptions {
  schema?: WebSocketMessageSchema
  maxPayload?: number
  /** Tamanho em bytes já conhecido pelo transporte (evita medir de novo). */
  size?: number
}

const decoder = new TextDecoder()
const encoder = new TextEncoder()

/** Decodificação e validação de mensagens recebidas, e serialização das enviadas. */
export const WebSocketMessage = Object.freeze({
  /**
   * Sem schema, o dado sai cru (`string` para texto, `Uint8Array` para binário).
   * Com schema: binário fecha com 1003, JSON inválido ou falha do schema com 1007.
   * Acima de `maxPayload` bytes: 1009. O motivo é sempre fixo; o erro do
   * schema vai em `cause` (para log) e, quando simples, em `issues`.
   */
  parse(raw: string | Uint8Array, isBinary: boolean, { schema, maxPayload, size }: WebSocketParseOptions = {}): WebSocketParseResult {
    if (maxPayload !== undefined) {
      const bytes = size ?? (typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength)
      if (bytes > maxPayload) return { ok: false, code: WebSocketCloseCode.MESSAGE_TOO_BIG, message: 'Message too big' }
    }

    if (!schema) {
      if (isBinary) return { ok: true, data: typeof raw === 'string' ? encoder.encode(raw) : raw }
      return { ok: true, data: typeof raw === 'string' ? raw : decoder.decode(raw) }
    }
    if (isBinary) return { ok: false, code: WebSocketCloseCode.UNSUPPORTED_DATA, message: 'Binary messages are not accepted' }

    let value: unknown
    try {
      value = JSON.parse(typeof raw === 'string' ? raw : decoder.decode(raw))
    } catch {
      return { ok: false, code: WebSocketCloseCode.INVALID_PAYLOAD, message: 'Invalid JSON' }
    }
    try {
      return { ok: true, data: schema.parse(value) }
    } catch (err) {
      const issues = WebSocketMessage.issues(err)
      return { ok: false, code: WebSocketCloseCode.INVALID_PAYLOAD, message: 'Invalid message', cause: err, ...(issues ? { issues } : {}) }
    }
  },

  /** `issues` de um erro de schema (zod e afins) como `{ path, message }`; `undefined` se o formato não for reconhecido. */
  issues(err: unknown): WebSocketIssue[] | undefined {
    const list = (err as { issues?: unknown } | null)?.issues
    if (!Array.isArray(list)) return undefined
    const out: WebSocketIssue[] = []
    for (const issue of list as Array<{ path?: unknown, message?: unknown }>) {
      if (typeof issue?.message !== 'string') return undefined
      const path = Array.isArray(issue.path) ? issue.path.filter((key): key is string | number => typeof key === 'string' || typeof key === 'number') : []
      out.push({ path, message: issue.message })
    }
    return out
  },

  /** Dado de saída: texto e binário intactos, o resto em JSON. */
  serialize(data: unknown): string | Uint8Array {
    if (typeof data === 'string' || data instanceof Uint8Array) return data
    if (data instanceof ArrayBuffer) return new Uint8Array(data)
    return JSON.stringify(data)
  }
})

/** Regras de códigos e motivos de fechamento (RFC 6455 §7.4). */
export const WebSocketCloseCode = Object.freeze({
  /** Códigos nomeados usados pelo plugin (§7.4.1). */
  NORMAL: 1000,
  GOING_AWAY: 1001,
  UNSUPPORTED_DATA: 1003,
  INVALID_PAYLOAD: 1007,
  POLICY_VIOLATION: 1008,
  MESSAGE_TOO_BIG: 1009,
  INTERNAL_ERROR: 1011,

  /** Bytes máximos do motivo (125 do frame de controle menos 2 do código). */
  MAX_REASON_BYTES: 123,

  /** Códigos que a aplicação pode enviar: 1000-1003, 1007-1014 (exceto 1015) e 3000-4999. */
  isValid(code: number): boolean {
    if (!Number.isInteger(code)) return false
    if (code >= 3000 && code <= 4999) return true
    return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014)
  },

  /** Lança `RangeError` para códigos proibidos (1004-1006, 1015, fora da faixa). */
  assert(code: number): number {
    if (!WebSocketCloseCode.isValid(code)) throw new RangeError(`Invalid WebSocket close code: ${code}`)
    return code
  },

  /** Corta o motivo em 123 bytes UTF-8 sem partir um caractere. */
  truncateReason(reason: string): string {
    if (Buffer.byteLength(reason) <= WebSocketCloseCode.MAX_REASON_BYTES) return reason
    // encodeInto só escreve caracteres inteiros; `read` conta as unidades UTF-16 lidas
    const { read } = encoder.encodeInto(reason, new Uint8Array(WebSocketCloseCode.MAX_REASON_BYTES))
    return reason.slice(0, read)
  }
})
