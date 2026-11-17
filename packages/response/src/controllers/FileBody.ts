import type { FileHandle } from 'fs/promises'
import type { ReadStream } from 'fs'

/** Opções de `FileBody.open()`: faixa de bytes inclusiva, como em `fs.createReadStream`. */
export interface FileBodyOptions {
  start?: number
  end?: number
}

/**
 * Corpo que é dono de um descritor de arquivo (`FileHandle`): o arquivo é
 * aberto uma vez (`FileBody.open`) e o fd é liberado no fim do envio, no
 * abort do cliente ou quando a resposta descarta o corpo (`HEAD`, 204/304),
 * sem reabrir pelo path. É um `AsyncIterable<Uint8Array>` com `destroy()`, então
 * `response.stream(body, { length: body.size })` funciona em todos os adapters
 * (Node/Express/Fastify: `pipeline`; Bun: vira `ReadableStream`).
 *
 * Bun: o sendfile do `Bun.serve` só vale para `Bun.file(path)`; um fd já aberto
 * é enviado por leitura em streaming. Para sendfile no Bun, use
 * `response.stream(Bun.file(body.path))` e `await body.close()`.
 *
 * `size` é um retrato do `stat()` na abertura: se o arquivo for truncado
 * durante o envio, o stream termina antes do `Content-Length` declarado e a
 * conexão é encerrada (o cliente vê um corpo incompleto).
 *
 * Entregue a `response.file()`/`stream()`, a resposta é dona do fd: se o
 * handler lançar depois, a resposta de erro troca o corpo e o fd é liberado.
 * Um `FileBody` aberto e nunca entregue à resposta não é liberado sozinho:
 * use `try/finally` com `await body.close()`. `whenClosed` resolve quando o
 * fd foi liberado.
 */
export class FileBody implements AsyncIterable<Uint8Array> {
  #stream: ReadStream | undefined = undefined
  #closed = false
  #closing: Promise<void> | undefined = undefined
  #markClosed!: () => void
  /** Resolve quando o fd foi liberado (fim do envio, abort, `close()`/`destroy()`). Nunca rejeita. */
  readonly whenClosed: Promise<void> = new Promise<void>((resolve) => { this.#markClosed = resolve })

  private constructor(
    readonly path: string,
    readonly handle: FileHandle,
    /** Bytes que serão enviados (já considerando `start`/`end`). */
    readonly size: number,
    private readonly range: FileBodyOptions
  ) {}

  /** Abre `path` e lê o tamanho. Rejeita com o erro original (ex.: ENOENT) sem deixar fd aberto. */
  static async open(path: string, options: FileBodyOptions = {}): Promise<FileBody> {
    const { open } = await import('fs/promises')
    return FileBody.fromHandle(path, await open(path, 'r'), options)
  }

  /**
   * Assume a posse de um `FileHandle` já aberto (ex.: aberto por quem validou
   * o arquivo). Se o `stat()` falhar, o handle é fechado e o erro repassado.
   */
  static async fromHandle(path: string, handle: FileHandle, options: FileBodyOptions = {}): Promise<FileBody> {
    try {
      const { size: total } = await handle.stat()
      const start = options.start ?? 0
      const end = Math.min(options.end ?? total - 1, total - 1)
      FileBody.checkRange(start, options.end, total)
      return new FileBody(path, handle, Math.max(0, end - start + 1), options)
    } catch (err) {
      await handle.close()
      throw err
    }
  }

  /**
   * Valida a faixa contra o tamanho `total`: inteiros não negativos, `start <= end`
   * e `start` dentro do arquivo (um arquivo vazio aceita só a faixa padrão).
   * Lança `RangeError` (o plugin static pode convertê-lo em 416).
   */
  static checkRange(start: number, end: number | undefined, total: number): void {
    const bad = (n: number) => !Number.isInteger(n) || n < 0
    if (bad(start) || (end !== undefined && (bad(end) || end < start))) {
      throw new RangeError(`[FileBody] Invalid range start=${start} end=${end}`)
    }
    if (start > 0 && start >= total) {
      throw new RangeError(`[FileBody] Range start ${start} is beyond the file size ${total}`)
    }
  }

  /** Descritor numérico (para quem precisa de `fstat` etc.). */
  get fd(): number { return this.handle.fd }

  /** `true` depois de o fd ser liberado. */
  get closed(): boolean { return this.#closed }

  [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    if (this.#closing || this.#stream) throw new Error('[FileBody] Body was already consumed or closed')
    // `autoClose`: o fd fecha no fim, no erro e no `destroy()` (abort do `pipeline`).
    this.#stream = this.handle.createReadStream({ ...this.range, autoClose: true })
    this.#stream.once('close', () => { this.#setClosed() })
    return this.#stream[Symbol.asyncIterator]() as AsyncIterator<Uint8Array>
  }

  /**
   * Libera o fd sem ler (chamado por `ResponseStream.discard`, no cancelamento
   * e quando a resposta troca o corpo). Idempotente. `close()` nunca rejeita,
   * então a promise descartada aqui não gera rejeição não observada.
   */
  destroy(): void {
    void this.close()
  }

  /**
   * Fecha o fd e resolve só depois que ele foi de fato liberado (com stream
   * iniciado, no `'close'` do stream). Idempotente; seguro depois do fim do
   * envio. Nunca rejeita (uma falha do `close()` do handle é ignorada).
   */
  async close(): Promise<void> {
    const stream = this.#stream
    if (stream) {
      // `#closed`/`whenClosed` mudam só no `'close'` do stream (ver o iterador); destroy() repetido é no-op.
      stream.destroy()
      return this.whenClosed
    }
    this.#closing ??= this.#release()
    return this.#closing
  }

  async #release(): Promise<void> {
    try {
      await this.handle.close()
    } catch {
      // fd já fechado por fora (EBADF): nada mais a liberar
    }
    this.#setClosed()
  }

  #setClosed(): void {
    this.#closed = true
    this.#markClosed()
  }
}
