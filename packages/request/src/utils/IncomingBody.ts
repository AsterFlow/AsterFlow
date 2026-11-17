import type { IncomingMessage, ServerResponse } from 'http'

/**
 * Corpo cru de um `IncomingMessage` (Node, Express, Fastify) como Web stream.
 *
 * Cada mensagem só pode ser reivindicada uma vez: depois de `stream()`, outra
 * leitura (inclusive `getBody()` no adapter Node) não espera por dados que
 * nunca chegariam.
 */
export class IncomingBody {
  static readonly #claimed = new WeakSet<IncomingMessage>()
  static readonly #responses = new WeakMap<IncomingMessage, ServerResponse>()

  /** Bytes descartados após `cancel()` antes de desistir e destruir a mensagem. */
  static drainLimit = 64 * 1024

  /**
   * Passado o `drainLimit`, a leitura para (`pause`) e a mensagem é destruída
   * quando a resposta ligada por `link()` termina (`'finish'`): a resposta de
   * erro (413, 502...) sai inteira antes do socket fechar, por mais lento que
   * seja o handler de erro. Este prazo (ms) é só o fallback para mensagens sem
   * resposta ligada. Um 413 do core leva `Connection: close`.
   */
  static drainGraceMs = 1000

  /**
   * Chunk como `Uint8Array`. Fatias de um buffer maior (pool do Node) são
   * copiadas, para quem guarda o chunk não ver os bytes mudarem depois;
   * buffers exclusivos seguem sem cópia.
   */
  static toBytes(chunk: Buffer | string): Uint8Array {
    if (typeof chunk === 'string') return new TextEncoder().encode(chunk)
    if (chunk.buffer.byteLength > chunk.byteLength) return Uint8Array.prototype.slice.call(chunk)
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  }

  /**
   * Descarta o restante do corpo, até `drainLimit` bytes. Acima disso (corpo
   * sem fim, ex.: chunked infinito) a leitura para e a mensagem é destruída
   * após `drainGraceMs`, o que fecha o socket e libera a conexão. `limit` e
   * `graceMs` por chamada (os adapters passam `AsterRequest.getDrainOptions()`:
   * `cap` e `timeoutMs` do app); `undefined` usa os statics de processo.
   */
  static drain(message: IncomingMessage, limit = IncomingBody.drainLimit, graceMs = IncomingBody.drainGraceMs): void {
    let drained = 0
    message.on('error', () => undefined)
    const onData = (chunk: Buffer | string) => {
      drained += chunk.length
      if (drained <= limit) return
      message.off('data', onData)
      message.pause()
      const response = IncomingBody.#responses.get(message)
      if (response) {
        if (response.writableFinished) message.destroy()
        else response.once('finish', () => message.destroy())
        return
      }
      const timer = setTimeout(() => message.destroy(), graceMs)
      timer.unref?.()
      if (typeof message.socket?.once === 'function') message.socket.once('close', () => clearTimeout(timer))
    }
    message.on('data', onData)
    message.resume()
  }

  /**
   * Liga a mensagem à sua `ServerResponse` (adapters Node, Express, Fastify):
   * `drain()` só destrói a mensagem depois que a resposta terminou de sair.
   */
  static link(message: IncomingMessage, response: ServerResponse): void {
    IncomingBody.#responses.set(message, response)
  }

  /** `true` quando o corpo já foi entregue como stream por `stream()`. */
  static isClaimed(message: IncomingMessage): boolean {
    return IncomingBody.#claimed.has(message)
  }

  /** `true` quando já não há corpo inteiro para ler (consumido, em leitura ou destruído). */
  static isConsumed(message: IncomingMessage): boolean {
    return IncomingBody.isClaimed(message) || message.readableEnded || message.destroyed || message.readableDidRead === true
  }

  /**
   * Stream do corpo, ou `null` se ele já foi consumido/reivindicado.
   *
   * Lê sob demanda (`pause`/`resume`, com backpressure). Ao contrário de
   * `Readable.toWeb`, cancelar o stream (ex.: o upstream de um proxy falhou)
   * não destrói o `IncomingMessage`: o restante do corpo é drenado e
   * descartado (até `drain.cap ?? drainLimit`; acima disso a conexão é fechada), e o socket segue vivo para a resposta de erro (502...).
   */
  static stream(message: IncomingMessage, drain: { cap?: number, timeoutMs?: number } = {}): ReadableStream<Uint8Array> | null {
    if (IncomingBody.isConsumed(message)) return null
    IncomingBody.#claimed.add(message)

    let detach = (): void => undefined
    return new ReadableStream<Uint8Array>({
      start(controller) {
        const onData = (chunk: Buffer | string) => {
          controller.enqueue(IncomingBody.toBytes(chunk))
          if ((controller.desiredSize ?? 0) <= 0) message.pause()
        }
        const onEnd = () => {
          detach()
          controller.close()
        }
        const onError = (err: Error) => {
          detach()
          controller.error(err)
        }
        detach = () => {
          message.off('data', onData)
          message.off('end', onEnd)
          message.off('error', onError)
        }
        message.on('data', onData)
        message.once('end', onEnd)
        message.once('error', onError)
        message.pause()
      },
      pull() {
        message.resume()
      },
      cancel() {
        detach()
        // Sem destruir: erros tardios são ignorados e o resto do corpo é descartado (com limite).
        IncomingBody.drain(message, drain.cap, drain.timeoutMs)
      }
    }, { highWaterMark: 1 })
  }

  /** Stream de bytes já bufferizados (corpo lido antes por `getBody()`). */
  static fromBuffer(bytes: Promise<Uint8Array>): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          const chunk = await bytes
          if (chunk.byteLength > 0) controller.enqueue(new Uint8Array(chunk))
          controller.close()
        } catch (err) {
          controller.error(err)
        }
      }
    })
  }
}
