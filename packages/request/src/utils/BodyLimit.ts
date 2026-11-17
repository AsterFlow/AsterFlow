/**
 * Corpo maior que o `maxBodyBytes` do app. O core o converte em 413
 * (`PAYLOAD_TOO_LARGE`). Use `BodyTooLargeError.is(err)` em vez de
 * `instanceof`: funciona com cópias duplicadas do pacote.
 */
export class BodyTooLargeError extends Error {
  readonly code = 'BODY_TOO_LARGE'
  readonly status = 413

  /**
   * `true` quando o limite estourado é o de uma chamada `getBody({ maxBytes })`,
   * não o `maxBodyBytes` global (uma falha memoizada mantém o flag).
   */
  readonly perCall: boolean

  constructor(readonly limit: number, options: { perCall?: boolean } = {}) {
    super(`Request body exceeds the ${options.perCall ? 'per-call ' : ''}limit of ${limit} bytes`)
    this.name = 'BodyTooLargeError'
    this.perCall = options.perCall ?? false
  }

  static is(err: unknown): err is BodyTooLargeError {
    return err instanceof Error && 'code' in err && err.code === 'BODY_TOO_LARGE'
  }
}

/**
 * O corpo já foi consumido por uma leitura `getBody({ maxBytes })` que falhou
 * pelo limite da chamada (sem `maxBodyBytes`/`body.maxBufferBytes` no app) e
 * não pode ser relido. Lançado no `getBody()` sem limite seguinte. Subclasse
 * de `BodyTooLargeError` (mesmo `code`/`status`/`limit`, `perCall: true`) para
 * quem já tratava o 413 repetido; distinga por `instanceof` ou `consumed`.
 */
export class BodyConsumedError extends BodyTooLargeError {
  readonly consumed = true

  constructor(limit: number) {
    super(limit, { perCall: true })
    this.name = 'BodyConsumedError'
    this.message = `Request body was consumed by a getBody({ maxBytes: ${limit} }) read that exceeded its per-call limit`
  }
}

/** Contagem de bytes do corpo contra `maxBodyBytes` (`undefined` = sem limite). */
export class BodyLimit {
  /**
   * Classe só com estáticos. O construtor explícito, chamado uma vez no
   * carregamento, existe porque a cobertura de funções do Bun conta o
   * construtor implícito como função nunca chamada (ver core-fixes.md).
   */
  constructor() {}
  // Só para a cobertura de funções do JSC/bun: sem uma instância, o construtor (classe só
  // com statics) conta como função nunca chamada. Não remover (ver .handoff/core-fixes.md).
  static { void new BodyLimit() }

  /** Lança `BodyTooLargeError` quando o `Content-Length` declarado já passa do limite. */
  static checkDeclared(contentLength: string | undefined, limit: number | undefined, options: { perCall?: boolean } = {}): void {
    if (limit === undefined || contentLength === undefined) return
    const declared = Number(contentLength)
    if (Number.isFinite(declared) && declared > limit) throw new BodyTooLargeError(limit, options)
  }

  /**
   * Stream que repassa os bytes e falha com `BodyTooLargeError` assim que o
   * total passa do limite (vale para corpo chunked). Sem limite devolve o
   * próprio stream.
   */
  static stream(source: ReadableStream<Uint8Array>, limit: number | undefined, contentLength?: string, drain: { cap?: number, timeoutMs?: number } = {}): ReadableStream<Uint8Array> {
    if (limit === undefined) return source
    try {
      BodyLimit.checkDeclared(contentLength, limit)
    } catch (err) {
      void source.cancel().catch(() => undefined)
      return new ReadableStream<Uint8Array>({ start: (controller) => controller.error(err) })
    }
    let total = 0
    const reader = source.getReader()
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read()
        if (done) return controller.close()
        total += value.byteLength
        if (total > limit) {
          void BodyLimit.drain(reader, drain)
          return controller.error(new BodyTooLargeError(limit))
        }
        controller.enqueue(value)
      },
      cancel(reason) {
        return reader.cancel(reason)
      }
    })
  }

  /**
   * Bytes ainda lidos (e descartados) depois de um estouro antes de cancelar a
   * origem. Drenar o resto do upload evita que o cliente receba reset/close
   * enquanto ainda envia (causa provável do flaky do Bun em conexões
   * keep-alive, não provada). `0` (padrão) cancela na hora, como antes.
   * Padrão de processo; `drain(reader, { cap })` aceita um valor por chamada e
   * `AsterFlowOptions.body.drainCap` (ou o static `AsterRequest.drainCap` da
   * classe registrada) o substitui por app (ver `AsterRequest.getDrainOptions()`).
   */
  static drainCap = 0
  /**
   * Tempo máximo (ms) da drenagem. Um cliente que manda bytes devagar não
   * segura o reader/conexão depois do 413: ao estourar, o reader é cancelado.
   */
  static drainTimeoutMs = 1000

  /**
   * Descarta até `cap` bytes (padrão `drainCap`) do reader por no máximo
   * `timeoutMs` (padrão `drainTimeoutMs`) e cancela; nunca rejeita.
   */
  static async drain(
    reader: { read(): Promise<{ done: boolean, value?: Uint8Array }>, cancel(): Promise<void> },
    options: { cap?: number, timeoutMs?: number } = {}
  ): Promise<void> {
    const cap = options.cap ?? BodyLimit.drainCap
    const timeoutMs = options.timeoutMs ?? BodyLimit.drainTimeoutMs
    if (cap <= 0) {
      // caminho padrão (cancelamento imediato): sem timer
      try {
        await reader.cancel()
      } catch {
        // origem já abortada
      }
      return
    }
    let drained = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const expired = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs)
    })
    try {
      while (drained < cap) {
        const result = await Promise.race([reader.read(), expired])
        if (result === 'timeout') break
        if (result.done) return
        drained += result.value?.byteLength ?? 0
      }
      await reader.cancel()
    } catch {
      // origem já abortada: nada a drenar
    } finally {
      clearTimeout(timer)
    }
  }

  /** Lê o stream inteiro como bytes, respeitando o limite; `drain` vale após um estouro (ver `stream()`). */
  static async bytes(source: ReadableStream<Uint8Array>, limit: number | undefined, drain: { cap?: number, timeoutMs?: number } = {}): Promise<Uint8Array> {
    return new Uint8Array(await new Response(BodyLimit.stream(source, limit, undefined, drain)).arrayBuffer())
  }

  /**
   * Lança `BodyTooLargeError` quando um corpo já parseado por outro framework
   * (Express/Fastify) passa do limite: `string`/`Buffer`/`Uint8Array` pelo
   * tamanho em bytes. Objetos (JSON já parseado) não têm tamanho cru
   * confiável: para eles valem o `Content-Length` e o limite do próprio parser.
   */
  static checkParsed(body: unknown, limit: number | undefined): void {
    if (limit === undefined) return
    const size = typeof body === 'string' ? Buffer.byteLength(body) : body instanceof Uint8Array ? body.byteLength : 0
    if (size > limit) throw new BodyTooLargeError(limit)
  }

  /** Lê o stream inteiro como texto UTF-8, respeitando o limite. */
  static async text(source: ReadableStream<Uint8Array>, limit: number | undefined): Promise<string> {
    return new Response(BodyLimit.stream(source, limit)).text()
  }

  /**
   * Roda `fn` com `target.maxBodyBytes` reduzido para `min(limit, atual)` e
   * restaura o valor original logo depois que `fn` retorna (síncrono, no
   * `finally`). Os adapters leem o limite de forma síncrona no início do
   * `getBody()`, então a leitura iniciada por `fn` usa o limite menor.
   */
  static with<T>(target: { maxBodyBytes: number | undefined }, limit: number, fn: () => T): T {
    const previous = target.maxBodyBytes
    target.maxBodyBytes = BodyLimit.min(limit, previous)
    try {
      return fn()
    } finally {
      target.maxBodyBytes = previous
    }
  }

  /** Menor entre `limit` e `current` (`undefined` = sem limite). */
  static min(limit: number, current: number | undefined): number {
    return current === undefined ? limit : Math.min(limit, current)
  }
}
