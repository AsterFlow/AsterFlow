import type { IncomingMessage, ServerResponse } from 'http'

/** `ServerResponse` visto estruturalmente (só o que o sinal usa). */
type ClosableOutput = Pick<ServerResponse, 'writableFinished' | 'destroyed' | 'once'> & { closed?: boolean, socket?: { destroyed?: boolean } | null }
/** `IncomingMessage` visto estruturalmente: aborta cedo quando o upload é cortado. */
type ClosableInput = Pick<IncomingMessage, 'complete' | 'once'>

/**
 * `AbortSignal` abortado quando o cliente desconecta antes do fim da resposta
 * (adapters Node, Express e Fastify; o Bun usa `request.signal` nativo).
 *
 * Só tem sentido antes do fim da resposta: depois que ela termina, o sinal não
 * aborta mais (no Bun, o sinal nativo pode abortar depois do envio; ignore-o aí).
 */
export class DisconnectSignal {
  /**
   * Classe só com estáticos. O construtor explícito, chamado uma vez no
   * carregamento, existe porque a cobertura de funções do Bun conta o
   * construtor implícito como função nunca chamada (ver core-fixes.md).
   */
  constructor() {}
  // Só para a cobertura de funções do JSC/bun: sem uma instância, o construtor (classe só
  // com statics) conta como função nunca chamada. Não remover (ver .handoff/core-fixes.md).
  static { void new DisconnectSignal() }

  /**
   * Sinal ligado ao `'close'` de `output`: aborta se a conexão fecha antes de
   * `writableFinished`. Uma resposta já fechada/destruída (ou com o socket
   * destruído) e não terminada aborta na hora, mesmo lida tarde. Com `input`,
   * também aborta no `'close'` do pedido com o corpo incompleto (upload cortado).
   */
  static from(output: ClosableOutput, input?: ClosableInput): AbortSignal {
    const controller = new AbortController()
    const abort = () => {
      if (!output.writableFinished && !controller.signal.aborted) controller.abort(new DOMException('The client closed the connection', 'AbortError'))
    }
    if (output.destroyed || output.closed === true || output.socket?.destroyed === true) {
      abort()
      return controller.signal
    }
    output.once('close', abort)
    input?.once('close', () => {
      if (!input.complete) abort()
    })
    return controller.signal
  }

  /** Sinal que nunca aborta (base sem `getSignal`). */
  static never(): AbortSignal {
    return new AbortController().signal
  }
}
