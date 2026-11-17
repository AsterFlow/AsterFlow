import {
  ERROR_LABELS,
  type ErrorBody,
  type ErrorDetails,
  type ErrorLabel
} from '../types/error'

const LABELS: Record<number, ErrorLabel> = ERROR_LABELS

/** Construtores dos corpos de erro padronizados do framework. */
export class HttpErrorBody {
  /**
   * Status HTTP -> rótulo canônico de erro. Status fora do mapa cai em
   * `HTTP_<status>`.
   */
  static label(status: number): ErrorLabel {
    return LABELS[status] ?? `HTTP_${status}`
  }

  /**
   * Monta o corpo de erro no formato oficial: `{ error, code, message, details? }`.
   *
   * O `error` sai do status HTTP (é sempre o rótulo canônico) e o `code` é o
   * código específico do erro - quem chama decide o `code`, o framework decide
   * o `error`.
   */
  static create(status: number, code: string, message: string, details?: ErrorDetails): ErrorBody {
    return {
      error: HttpErrorBody.label(status),
      code,
      message,
      ...(details !== undefined ? { details } : {})
    }
  }

  /**
   * Corpo 500 de exceção não tratada: mensagem fixa (não vaza `err.message` em
   * produção); o motivo só vai em `details.reason` fora de produção.
   */
  static internal(err: unknown): ErrorBody {
    return HttpErrorBody.create(
      500,
      'INTERNAL_ERROR',
      'Internal server error',
      process.env.NODE_ENV !== 'production'
        ? { reason: err instanceof Error ? err.message : String(err) }
        : undefined
    )
  }
}

/**
 * Monta o corpo de erro no formato oficial: `{ error, code, message, details? }`.
 *
 * @deprecated Use `HttpErrorBody.create()`; mantida só por compatibilidade.
 */
export function errorBody(
  status: number,
  code: string,
  message: string,
  details?: ErrorDetails
): ErrorBody {
  return HttpErrorBody.create(status, code, message, details)
}
