import type { Writable } from 'stream'
import type { StreamBody } from '../types/response'

/** `Readable` do Node visto estruturalmente (sem importar `stream` em runtime). */
interface DestroyableStream {
  destroy(error?: Error): unknown
}

/** `fs.ReadStream` antes de abrir o arquivo (`pending` até o `'ready'`). */
interface PendingStream {
  pending: true
  once(event: string, listener: (...args: unknown[]) => void): unknown
  off(event: string, listener: (...args: unknown[]) => void): unknown
}

/** `Bun.file()` visto estruturalmente (um `Blob` em memória não tem `name`). */
interface LazyFile extends Blob {
  name: string
  exists(): Promise<boolean>
  /** Presente no `BunFile`: resolve também para um `slice()` (ver `ready()`). */
  stat?(): Promise<unknown>
  /** `Blob.slice()` (fora dos tipos de `Blob` usados aqui): relativo ao próprio slice. */
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> }
}

/** Códigos de erro que significam "o cliente foi embora" durante o envio. */
const ABORT_CODES = new Set(['ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET', 'EPIPE', 'ERR_STREAM_DESTROYED'])

/** Status que nunca levam corpo (o `Response` da Fetch API lança se houver um). */
const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304])

/**
 * Falha durante o envio de um corpo em streaming, depois que os cabeçalhos já
 * saíram: não há como responder 500. `aborted` é `true` quando o cliente
 * fechou a conexão (caso esperado, logado em `debug` pelo adapter).
 */
export class ResponseStreamError extends Error {
  override readonly name = 'ResponseStreamError'
  readonly aborted: boolean

  constructor(message: string, options: { cause: unknown, aborted: boolean }) {
    super(message, { cause: options.cause })
    this.aborted = options.aborted
  }
}

/**
 * Detecção e conversão de corpos em streaming (`StreamBody`) para cada
 * transporte: `ReadableStream`/`Blob` para a Fetch API e `pipeline` com
 * backpressure para o `ServerResponse` do Node.
 */
export class ResponseStream {
  /** `true` para `ReadableStream`, `Blob`/`Bun.file()` e qualquer `AsyncIterable` (inclui `Readable` do Node). */
  static isStream(value: unknown): value is StreamBody {
    if (typeof value !== 'object' || value === null) return false
    if (value instanceof ReadableStream || value instanceof Blob) return true
    return Symbol.asyncIterator in value && typeof value[Symbol.asyncIterator] === 'function'
  }

  /** Status que não admitem corpo (101, 103, 204, 205, 304). */
  static isNullBodyStatus(status: number): boolean {
    return NULL_BODY_STATUS.has(status)
  }

  /**
   * Corpo aceito pelo `Response` da Fetch API. `ReadableStream` e `Blob` passam
   * intactos (o Bun envia `Bun.file()` com sendfile); um `AsyncIterable` vira
   * um `ReadableStream` sob demanda (pull), sem `ReadableStream.from` (Node 20.6+).
   * Se o iterable falhar, `onError` recebe um `ResponseStreamError` e o stream
   * é abortado com o erro original (o cliente vê o corpo cortado, não um fim
   * limpo). Com `silentAbort` o abort vai sem motivo, para transportes que
   * imprimiriam o erro de novo (Bun.serve); use-o só quando `onError` já loga.
   */
  static toWeb(body: StreamBody, onError?: (err: ResponseStreamError) => void, options: { silentAbort?: boolean } = {}): ReadableStream<Uint8Array> | Blob {
    if (body instanceof ReadableStream || body instanceof Blob) return body

    const iterator = body[Symbol.asyncIterator]()
    const encoder = new TextEncoder()
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { value, done } = await iterator.next()
          if (done) controller.close()
          else controller.enqueue(typeof value === 'string' ? encoder.encode(value) : value)
        } catch (err) {
          onError?.(new ResponseStreamError('Failed to stream the response body', { cause: err, aborted: false }))
          // `silentAbort`: aborta sem motivo (o Bun.serve reimprime no stderr o
          // stack de qualquer motivo); o cliente vê o mesmo corte de conexão.
          controller.error(options.silentAbort ? undefined : err)
        }
      },
      async cancel(reason) {
        await iterator.return?.(reason)
        ResponseStream.destroy(body)
      }
    })
  }

  /**
   * Espera uma fonte que ainda abre: `fs.ReadStream` pendente (até `'ready'`)
   * ou `Bun.file()` (checa `exists()`). Rejeita com o erro da abertura (ex.:
   * `ENOENT`) e libera a fonte. `undefined` quando não há o que esperar, para
   * o envio seguir síncrono.
   */
  static ready(body: StreamBody): Promise<void> | undefined {
    if (ResponseStream.isPending(body)) {
      return new Promise<void>((resolve, reject) => {
        const onReady = () => {
          body.off('error', onError)
          resolve()
        }
        const onError = (err: unknown) => {
          body.off('ready', onReady)
          reject(err)
        }
        body.once('ready', onReady)
        body.once('error', onError)
      })
    }
    if (ResponseStream.isLazyFile(body)) {
      return body.exists().then(async (exists) => {
        if (exists) return
        // Um `Bun.file().slice()` reporta `exists() === false` mesmo com o arquivo
        // presente; `stat()` resolve no arquivo original (e rejeita com o ENOENT real).
        if (typeof body.stat === 'function') {
          await body.stat()
          // O `stat()` olha o arquivo inteiro: um slice fora do arquivo (`slice(a, b)` com `a`
          // além do fim, ou `b` além do fim) teria `size` maior que os bytes lidos e o envio sairia
          // truncado. Ler o último byte do slice confirma que ele está todo dentro do arquivo.
          if (body.size > 0 && (await body.slice(body.size - 1, body.size).arrayBuffer()).byteLength === 0) {
            throw Object.assign(new RangeError(`The file slice of ${body.size} bytes is out of range for '${body.name}'`), { code: 'ERR_OUT_OF_RANGE' })
          }
          return
        }
        throw Object.assign(new Error(`ENOENT: no such file or directory, '${body.name}'`), { code: 'ENOENT' })
      })
    }
    return undefined
  }

  /** Libera a fonte sem lê-la (status sem corpo, `HEAD`, envio abortado). */
  static async discard(body: StreamBody): Promise<void> {
    try {
      if (body instanceof Blob) return
      if (body instanceof ReadableStream) {
        if (!body.locked) await body.cancel()
        return
      }
      if (ResponseStream.destroy(body)) return
      await body[Symbol.asyncIterator]().return?.()
    } catch {
      // A fonte já falhou ou foi fechada: nada mais a liberar.
    }
  }

  /**
   * Envia o corpo para um `Writable` (o `ServerResponse`) com `pipeline`:
   * backpressure, e a fonte é destruída se o cliente abortar. Falhas viram
   * `ResponseStreamError` (os cabeçalhos já foram enviados).
   */
  static async pipe(body: StreamBody, output: Writable): Promise<void> {
    const { Readable } = await import('stream')
    const { pipeline } = await import('stream/promises')
    const source = body instanceof Blob
      ? Readable.fromWeb(body.stream() as Parameters<typeof Readable.fromWeb>[0])
      : body instanceof ReadableStream
        ? Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0])
        : body

    try {
      await pipeline(source, output)
    } catch (err) {
      const code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : ''
      const aborted = ABORT_CODES.has(code)
      throw new ResponseStreamError(aborted ? 'Client closed the connection while streaming the response' : 'Failed to stream the response body', { cause: err, aborted })
    }
  }

  private static isPending(body: StreamBody): body is StreamBody & PendingStream {
    return 'pending' in body && body.pending === true && 'once' in body && typeof body.once === 'function'
  }

  private static isLazyFile(body: StreamBody): body is LazyFile {
    return body instanceof Blob && 'name' in body && typeof body.name === 'string' && 'exists' in body && typeof body.exists === 'function'
  }

  /** `destroy()` de um `Readable` do Node (estrutural). `true` se a fonte tinha `destroy`. */
  private static destroy(body: object): boolean {
    if (!('destroy' in body) || typeof body.destroy !== 'function') return false
    ;(body as DestroyableStream).destroy()
    return true
  }
}
