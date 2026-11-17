import type { Request } from '@asterflow/request'
import type { Logger } from 'asterflow'
import { AsterResponse, ResponseStreamError } from '@asterflow/response'
import {
  Runtime,
  type ClassResolver,
  type CloseOptions,
  type OptionsDriver,
  type ServerHandle,
  type ServerMap,
  type UpgradeContext,
  type UpgradeHandler
} from '../types/adapter'
import { AdapterErrors } from '../utils/errorHandler'
import { UpgradeRegistry } from './UpgradeRegistry'

/**
 * Sem campos `#private`: o core clona o singleton com `Object.create` por app
 * e o brand check de um campo privado falharia no clone. Estado por app fica
 * em campos públicos (o core os redefine como próprios do driver) e o
 * comportamento no prototype, onde os mixins alcançam.
 */
export class Adapter<Type extends Runtime> {
  readonly runtime: Type
  readonly listen: OptionsDriver<Type>['listen']
  /** Definido pelo core (`app.logger.child('adapter')`); sem ele (uso avulso) os erros vão para o `console`. */
  logger: Logger | undefined = undefined
  /**
   * Resolve a classe efetiva (com mixins do app) de `Request`/`AsterResponse`.
   * O core substitui por `app.classes`; o padrão devolve a própria classe.
   */
  classes: ClassResolver = { get: (base) => base }
  onRequest: ((request: Request<Type>, response: AsterResponse) => Promise<AsterResponse> | AsterResponse) | undefined = undefined
  /**
   * Última etapa antes do envio, para TODA resposta (rota, 404, curto-circuito,
   * 422, exceções e erros do adapter). O core a liga aos hooks `onSend` dos plugins.
   */
  onSend: ((request: Request<Type>, response: AsterResponse) => Promise<AsterResponse> | AsterResponse) | undefined = undefined
  /**
   * Depois do envio, uma vez por pedido, com a resposta que realmente saiu
   * (inclusive o 500 de fallback) e o erro do envio, se houve. Erros dele são
   * logados e engolidos. O core o liga aos hooks `onFinal` dos plugins.
   */
  onFinal: ((request: Request<Type>, response: AsterResponse, error?: unknown) => Promise<void> | void) | undefined = undefined
  /** Limite do corpo em bytes, copiado para `request.maxBodyBytes` (`AsterFlowOptions.maxBodyBytes`). */
  maxBodyBytes: number | undefined = undefined
  /** Drenagem após 413 (`AsterFlowOptions.body`), copiada para `request.drainCap`/`request.drainTimeoutMs`. */
  drainCap: number | undefined = undefined
  drainTimeoutMs: number | undefined = undefined
  /** Teto de bufferização de `getBody({ maxBytes })` sem `maxBodyBytes` (`AsterFlowOptions.body.maxBufferBytes`), copiado para `request.maxBufferBytes`. */
  maxBufferBytes: number | undefined = undefined
  /** Padrão do app para `request.getOrigin()` (`AsterFlowOptions.trustProxy`), copiado para `request.trustProxy`. */
  trustProxy: boolean | undefined = undefined
  /** Servidor em execução (definido pelo `listen()`, limpo pelo `close()`). */
  handle: ServerHandle<Type> | undefined = undefined
  /** `close()` em andamento; chamadas concorrentes esperam a mesma `Promise`. */
  closing: Promise<void> | undefined = undefined
  /** Handlers de upgrade (WebSocket) deste app; o core cria um por app. */
  upgrades: UpgradeRegistry<Type> = new UpgradeRegistry<Type>()

  constructor ({ runtime, listen }: OptionsDriver<Type> & ThisType<Adapter<Type>>) {
    this.runtime = runtime
    this.listen = listen
  }

  /** Servidor nativo (`http.Server` ou `Bun.Server`) depois do `listen()`; `undefined` antes e após o `close()`. */
  get server(): ServerMap[Type] | undefined {
    return this.handle?.server
  }

  /**
   * Registra um handler de upgrade (WebSocket). Pode ser chamado antes ou
   * depois do `listen()`; devolve a função que o remove.
   */
  onUpgrade(handler: UpgradeHandler<Type>): () => void {
    return this.upgrades.add(handler)
  }

  /** Chamado pelos adapters a cada pedido de upgrade; `true` quando algum handler o assumiu. */
  async upgrade(context: UpgradeContext<Type>): Promise<boolean> {
    return this.upgrades.run(context)
  }

  /**
   * Para o servidor e resolve quando ele fechou. Sem `listen()` (ou já
   * fechado) não faz nada. `force` fecha também as conexões ativas.
   * O `handle` só é limpo depois que o `stop()` resolve: se ele falhar, o
   * `close()` rejeita e pode ser repetido.
   */
  close(options: CloseOptions = {}): Promise<void> {
    const handle = this.handle
    if (!handle) return Promise.resolve()
    this.closing ??= (async () => {
      try {
        await handle.stop(options)
        if (this.handle === handle) this.handle = undefined
      } finally {
        this.closing = undefined
      }
    })()
    return this.closing
  }

  /** Erro para um segundo `listen()` sem `close()` (o primeiro servidor ficaria inalcançável). */
  protected alreadyListening(): Error | undefined {
    return this.handle ? new Error('The adapter is already listening; call close() before calling listen() again') : undefined
  }

  /**
   * Caminho único de todos os runtimes: roda o `onRequest`, depois o `onSend`,
   * e entrega a resposta ao `send` nativo do adapter. Sem `onRequest`, ou se o
   * handler ou a serialização lançarem, o `send` recebe o 500 padronizado (que
   * também passa pelo `onSend`; se o `onSend` lançar aí, o 500 sai como está).
   * Nunca rejeita: se até o 500 falhar (ex.: cabeçalhos já enviados) resolve
   * `undefined`. Falha num corpo em streaming (`ResponseStreamError`) só é logada.
   */
  async dispatch<T>(request: Request<Type>, send: (response: AsterResponse) => T | Promise<T>): Promise<T | undefined> {
    if (this.maxBodyBytes !== undefined && request.maxBodyBytes === undefined) request.maxBodyBytes = this.maxBodyBytes
    if (this.drainCap !== undefined && request.drainCap === undefined) request.drainCap = this.drainCap
    if (this.drainTimeoutMs !== undefined && request.drainTimeoutMs === undefined) request.drainTimeoutMs = this.drainTimeoutMs
    if (this.trustProxy !== undefined && request.trustProxy === undefined) request.trustProxy = this.trustProxy
    if (this.maxBufferBytes !== undefined && request.maxBufferBytes === undefined) request.maxBufferBytes = this.maxBufferBytes
    // Resposta entregue ao `send` (a última tentativa) e a falha do envio, para o `onFinal`.
    let sent: AsterResponse | undefined
    let failure: unknown
    try {
      const response = this.onRequest ? await this.onRequest(request, new (this.classes.get(AsterResponse))()) : AdapterErrors.missingHandler(this.classes.get(AsterResponse))
      sent = this.forHead(request, this.onSend ? await this.onSend(request, response) : response)
      return await send(sent)
    } catch (err) {
      if (err instanceof ResponseStreamError) {
        failure = err
        this.reportStreamError(err)
        return undefined
      }

      try {
        const fallback = AdapterErrors.toResponse(err, this.logger, this.classes.get(AsterResponse))
        sent = this.forHead(request, await this.sendHook(request, fallback))
        return await send(sent)
      } catch (fatal) {
        failure = fatal
        if (this.logger) this.logger.error('Failed to send the error response', fatal)
        else console.error('Failed to send the error response:', fatal)
        return undefined
      }
    } finally {
      if (this.onFinal && sent) await this.finalHook(request, sent, failure)
    }
  }

  /**
   * `HEAD` (RFC 9110 §9.3.2): depois dos `onSend`, a resposta é marcada com
   * `asHead()` e sai sem corpo em qualquer transporte, mantendo cabeçalhos e
   * `Content-Length`. Respostas sem `asHead` (cópias antigas do pacote) seguem como estão.
   */
  protected forHead(request: Request<Type>, response: AsterResponse): AsterResponse {
    if (request.getMethod().toUpperCase() === 'HEAD' && typeof response.asHead === 'function') response.asHead()
    return response
  }

  /** `onFinal` protegido: uma falha dele é logada, nunca chega ao transporte. */
  protected async finalHook(request: Request<Type>, response: AsterResponse, error: unknown): Promise<void> {
    try {
      await this.onFinal?.(request, response, error)
    } catch (err) {
      if (this.logger) this.logger.error('onFinal failed', err)
      else console.error('onFinal failed:', err)
    }
  }

  /**
   * Loga uma falha de corpo em streaming (cabeçalhos já enviados): abort do
   * cliente em `debug`, falha da fonte em `error`. Os adapters Fetch (Bun,
   * Fastify) a passam como `onStreamError` de `toResponse()`.
   */
  reportStreamError(err: ResponseStreamError): void {
    if (err.aborted) this.logger?.debug('Client closed the connection while streaming the response')
    else if (this.logger) this.logger.error('Failed to stream the response body', err.cause)
    else console.error('Failed to stream the response body:', err.cause)
  }

  /** `onSend` no caminho de erro: se ele também lançar, a resposta de erro sai sem ele. */
  protected async sendHook(request: Request<Type>, response: AsterResponse): Promise<AsterResponse> {
    if (!this.onSend) return response
    try {
      return await this.onSend(request, response)
    } catch (err) {
      if (this.logger) this.logger.error('onSend failed while sending an error response', err)
      else console.error('onSend failed while sending an error response:', err)
      return response
    }
  }
}
