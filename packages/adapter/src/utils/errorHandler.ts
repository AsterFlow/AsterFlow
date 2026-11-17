import {
  AsterResponse,
  HttpErrorBody,
  isAsterResponse
} from '@asterflow/response'
import type { Logger } from 'asterflow'

/** Respostas e erros padronizados dos adapters (uso interno do pacote). */
export class AdapterErrors {
  /**
   * Converte qualquer valor lançado numa resposta 500 no formato oficial
   * (`HttpErrorBody.internal`: mensagem fixa, motivo só fora de produção). Uma
   * `AsterResponse` lançada passa adiante como está. `Response`: a classe
   * efetiva do app (`classes.get(AsterResponse)`, com mixins).
   */
  static toResponse(err: unknown, logger?: Logger, Response: typeof AsterResponse = AsterResponse): AsterResponse {
    if (isAsterResponse(err)) return err

    if (logger) logger.error('Unhandled exception in adapter', err)
    else console.error('Unhandled exception in adapter:', err)
    return new Response().status(500).json(HttpErrorBody.internal(err))
  }

  /**
   * Resposta para o adapter sem `onRequest` definido (erro de configuração do
   * app, não do pedido).
   */
  static missingHandler(Response: typeof AsterResponse = AsterResponse): AsterResponse {
    return new Response().status(500).json(HttpErrorBody.create(500, 'INTERNAL_ERROR', 'The onRequest() function must be defined before the listen() function.'))
  }

  /** Qualquer valor lançado como `Error` (o original fica em `cause`). */
  static toError(err: unknown): Error {
    return err instanceof Error ? err : new Error(String(err), { cause: err })
  }

  /** Último recurso quando nem o 500 padronizado pôde ser enviado. */
  static bare(): Response {
    return new Response(null, { status: 500 })
  }
}
