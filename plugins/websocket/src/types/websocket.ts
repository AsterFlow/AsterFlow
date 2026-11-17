import type { Runtime } from '@asterflow/adapter'
import type { AsterRequest } from '@asterflow/request'
import type { AnySchema, InferSchema } from '@asterflow/router'
import type { WebSocketConnection } from '../controllers/WebSocketConnection'

/** Pedido HTTP de upgrade visto pelo plugin (qualquer runtime). */
export type WebSocketRequest = AsterRequest<Runtime>

/**
 * Resultado de `conn.send()`: `sent` (entregue ao socket), `queued` (aceito,
 * mas o buffer de saída está cheio), `dropped` (descartado por backpressure)
 * ou `closed` (o socket não está aberto).
 */
export type WebSocketSendStatus = 'sent' | 'queued' | 'dropped' | 'closed'

/** Dado aceito por `send()`: texto, binário ou um valor serializado em JSON. */
export type WebSocketOutgoing = string | Uint8Array | ArrayBuffer | object | number | boolean | null

/**
 * Política de `Origin` (proteção contra CSWSH): lista de origens exatas
 * (`https://app.example.com`; `'null'` só passa se listado) ou um predicado.
 * Sem `Origin`, vale `allowMissingOrigin` antes de qualquer política: o
 * predicado só é chamado com uma origem presente. O upgrader sempre passa o
 * pedido; `request` só é `undefined` em chamadas diretas a
 * `WebSocketHandshake.checkOrigin` sem ele.
 */
export type WebSocketOriginPolicy =
  | readonly string[]
  | ((origin: string, request: WebSocketRequest | undefined) => boolean)

export interface WebSocketConfig {
  /**
   * Origens aceitas. Sem lista: só a mesma origem, comparando apenas o host
   * do `Origin` com o `Host` (o esquema é ignorado: `https` x `wss`).
   */
  origins?: WebSocketOriginPolicy
  /** Aceita clientes sem `Origin` (clientes não-navegador). Padrão `true`. */
  allowMissingOrigin: boolean
  /**
   * Atrás de um proxy (TLS terminado nele), a checagem de mesma origem usa o
   * primeiro `X-Forwarded-Host` no lugar do `Host`. Padrão `false`.
   */
  trustProxy: boolean
  /** Subprotocolos suportados, em ordem de preferência (`Sec-WebSocket-Protocol`). */
  protocols?: readonly string[]
  /** Tamanho máximo de mensagem em bytes (fecha com 1009). Padrão 1 MiB. */
  maxPayload: number
  /** Intervalo do ping/pong em ms (Node/Express/Fastify); `0` desliga. Padrão 30000. */
  heartbeatInterval: number
  /** Bun: segundos sem tráfego antes de fechar (com `sendPings`). Padrão 120. */
  idleTimeout: number
  /** Bytes pendentes no socket a partir dos quais `send()` aplica `backpressure`. Padrão 1 MiB. */
  maxBufferedAmount: number
  /**
   * Mensagens recebidas aguardando o handler (fila serial). Acima disso a
   * conexão fecha com 1008 (`Too many pending messages`). Padrão 1024.
   */
  maxQueuedMessages: number
  /** `drop` descarta a mensagem; `close` fecha a conexão com 1008. */
  backpressure: 'drop' | 'close'
  /** Tempo (ms) que o `app.close()` espera o handshake de fechamento antes de derrubar os sockets. */
  closeTimeout: number
  /** Compressão `permessage-deflate`. Padrão `false`. */
  perMessageDeflate: boolean
  /**
   * Mensagem inválida para o schema: `close` (1007, motivo fixo `Invalid message`)
   * ou `error` (envia `{ error, message, issues? }` e mantém aberto).
   */
  invalidMessage: 'close' | 'error'
}

export const DEFAULT_CONFIG: WebSocketConfig = {
  origins: undefined,
  allowMissingOrigin: true,
  trustProxy: false,
  protocols: undefined,
  maxPayload: 1024 * 1024,
  heartbeatInterval: 30_000,
  idleTimeout: 120,
  maxBufferedAmount: 1024 * 1024,
  maxQueuedMessages: 1024,
  backpressure: 'drop',
  closeTimeout: 5_000,
  perMessageDeflate: false,
  invalidMessage: 'close'
}

/**
 * Parâmetros de um path (`/chat/:room` -> `{ room: string }`). Tipos do
 * url-parser (`:id.number`, `:on.boolean`, `:tags.array`) viram o tipo
 * correspondente, como o core faz em `url.getParams()`.
 */
export type WebSocketParams<Path extends string> =
  string extends Path
    ? Record<string, string>
    : Path extends `${string}:${infer Rest}`
      ? Rest extends `${infer Name}/${infer Tail}`
        ? { [K in ParamName<Name>]: ParamType<Name> } & WebSocketParams<`/${Tail}`>
        : { [K in ParamName<Rest>]: ParamType<Rest> }
      : {}

type ParamName<Segment extends string> =
  Segment extends `${infer Name}=${string}` ? ParamName<Name>
    : Segment extends `${infer Name}.${string}` ? Name
      : Segment

type ParamType<Segment extends string> =
  Segment extends `${string}.${infer Type}`
    ? Type extends `number${string}` ? number
      : Type extends `boolean${string}` ? boolean
        : Type extends `array${string}` ? string[]
          : string
    : string

/** Dado recebido por `message`: tipado pelo schema, ou cru (`string` para texto, `Uint8Array` para binário). */
export type WebSocketMessageData<S> = [S] extends [AnySchema] ? InferSchema<S> : string | Uint8Array

/** Dados anexados pelo hook `upgrade` (objeto devolvido) em `conn.data`. */
export type WebSocketUpgradeResult<Data> = boolean | Data

/** Opções de `.ws({...})` numa rota. */
export interface WebSocketRouteOptions<
  S extends AnySchema | undefined = AnySchema | undefined,
  Params extends Record<string, unknown> = Record<string, string>,
  Data extends object = Record<string, unknown>
> {
  /** Schema (zod/tsh) das mensagens: texto é `JSON.parse` + `.parse()`; falha fecha com 1007. */
  schema?: S
  /** Sobrescreve `origins` do plugin nesta rota. */
  origins?: WebSocketOriginPolicy
  /**
   * Limite de mensagem desta rota (bytes); nunca acima do limite do plugin.
   * Node/Express/Fastify recusam o frame já na leitura; no Bun o limite
   * nativo é o do plugin e o da rota é conferido depois do frame recebido.
   */
  maxPayload?: number
  /**
   * Autenticação no handshake: `false` recusa com 401 (`WWW-Authenticate: Bearer`);
   * um objeto vira `conn.data`; lançar um `WebSocketError` responde com o status dele.
   */
  upgrade?(request: WebSocketRequest): WebSocketUpgradeResult<Data> | Promise<WebSocketUpgradeResult<Data>>
  open?(conn: WebSocketConnection<Params, Data>): void | Promise<void>
  message?(conn: WebSocketConnection<Params, Data>, data: WebSocketMessageData<S>): void | Promise<void>
  close?(conn: WebSocketConnection<Params, Data>, code: number, reason: string): void
  error?(conn: WebSocketConnection<Params, Data>, error: Error): void
  /** O buffer de saída esvaziou depois de um `send()` com `queued`. */
  drain?(conn: WebSocketConnection<Params, Data>): void
}

/** Forma apagada das opções, como ficam em `route.extensions.ws`. */
export type AnyWebSocketRouteOptions = WebSocketRouteOptions<AnySchema | undefined, Record<string, unknown>, object>
