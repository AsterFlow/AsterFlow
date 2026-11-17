import type { Request } from '@asterflow/request'
import type { AsterResponse} from '@asterflow/response'
import type { ServeOptions as BunServeOptions, Server as BunServer } from 'bun'
import type { Express } from 'express'
import type { FastifyInstance, FastifyListenOptions } from 'fastify'
import type { IncomingMessage, Server as HttpServer } from 'http'
import type { ListenOptions } from 'net'
import type { Duplex } from 'stream'
import type { Adapter } from '../controllers/Adapter'

/**
 * Estrutural (sem depender de `@asterflow/plugin`): `ClassRegistry` satisfaz.
 * `C extends object` (e não um construtor) preserva os genéricos da classe na inferência.
 */
export interface ClassResolver { get<C extends object>(base: C): C }

export enum Runtime {
  Bun = 'bun',
  Express = 'express',
  Node = 'node',
  Fastify = 'fastify',
}

export type ExpressListenArgs =
  | [port: number, hostname: string, backlog: number, callback?: (err?: Error) => void]
  | [port: number, hostname: string, callback?: (err?: Error) => void]
  | [port: number, callback?: (err?: Error) => void]
  | [path: string, callback?: (err?: Error) => void]

export type FastifyListenArgs = [fastify: FastifyInstance, params: FastifyListenOptions, callback: (err: Error | null, address: string) => void]
// `Omit` distributivo: o comum colapsaria a união (unix | hostname) e exigiria cast no `Bun.serve`.
type BunOptions = BunServeOptions extends infer Option ? Option extends unknown ? Omit<Option, 'fetch'> : never : never
export type BunListenArgs = [options: BunOptions, callback?: (err: Error | null) => void]
export type NodeListenArgs = [options: ListenOptions, callback?: (err: Error | null) => void]

export interface ListenParams {
  [Runtime.Bun]: BunListenArgs
  [Runtime.Fastify]: FastifyListenArgs
  [Runtime.Express]: [app: Express, ExpressListenArgs]
  [Runtime.Node]: NodeListenArgs
}

export type AnyAdapter = 
  | Adapter<Runtime.Bun>
  | Adapter<Runtime.Express>
  | Adapter<Runtime.Node>
  | Adapter<Runtime.Fastify>

export type OptionsDriver<Type extends Runtime> = {
  runtime: Type
  listen: (...params: ListenParams[Type]) => void
  onRequest?: (
    request: Request<Type>,
    response?: AsterResponse
  ) => AsterResponse | Promise<AsterResponse>
}

/** Servidor nativo de cada runtime, exposto em `adapter.server` depois do `listen()`. */
export interface ServerMap {
  [Runtime.Bun]: BunServer<unknown>
  [Runtime.Express]: HttpServer
  [Runtime.Fastify]: HttpServer
  [Runtime.Node]: HttpServer
}

/** Opções de `adapter.close()`/`app.close()`. */
export interface CloseOptions {
  /**
   * Fecha também as conexões ativas (keep-alive, pedidos em andamento e
   * sockets promovidos a WebSocket), sem esperar por elas. Sem `force`, o
   * servidor espera os pedidos em andamento e os WebSockets abertos: feche-os
   * de forma graciosa no `beforeClose` do plugin.
   */
  force?: boolean
  /**
   * Tempo máximo (ms) do fechamento gracioso; ao estourar, as conexões
   * restantes (pedidos em andamento, SSE, downloads lentos, WebSockets) são
   * fechadas como em `force`.
   *
   * Padrões diferentes por adapter:
   * - Bun: **3000 ms**. O `server.stop()` gracioso do Bun 1.4 às vezes não
   *   resolve depois de um pedido cujo corpo foi cancelado (413 do
   *   `maxBodyBytes`). Depois do prazo, o `close()` espera no máximo mais
   *   1000 ms pelo `stop(true)` (que ainda aguarda handlers pendentes). O total
   *   (4 s) fica abaixo do timeout de 5 s dos hooks do `bun:test`.
   * - Node, Express e Fastify: `Infinity` (espera sem limite, como antes).
   *
   * Use `Infinity` no Bun para o comportamento antigo, ou um valor finito nos
   * adapters Node para o mesmo limite do Bun. Em teardown de testes, passe um
   * valor pequeno (ex.: `close({ graceMs: 500 })`).
   */
  graceMs?: number
}

/** Servidor em execução, guardado pelo `listen()` de cada adapter em `adapter.handle`. */
export interface ServerHandle<Type extends Runtime = Runtime> {
  server: ServerMap[Type]
  /** Para o servidor; resolve quando ele terminou de fechar. */
  stop(options: CloseOptions): Promise<void>
}

/** Pedido de upgrade no Node, Express e Fastify (evento `'upgrade'` do `http.Server`). */
export interface NodeUpgradeContext<Type extends Runtime.Node | Runtime.Express | Runtime.Fastify = Runtime.Node> {
  runtime: Type
  /** Criado com `createNodeRequest` e a classe `Request` efetiva do app (mixins). */
  request: Request<Runtime.Node>
  raw: IncomingMessage
  socket: Duplex
  head: Buffer
  server: HttpServer
}

/** Pedido de upgrade no Bun: o handler chama `server.upgrade(raw, { data })`. */
export interface BunUpgradeContext {
  runtime: Runtime.Bun
  request: Request<Runtime.Bun>
  raw: globalThis.Request
  server: BunServer<unknown>
}

export interface UpgradeContextMap {
  [Runtime.Bun]: BunUpgradeContext
  [Runtime.Express]: NodeUpgradeContext<Runtime.Express>
  [Runtime.Fastify]: NodeUpgradeContext<Runtime.Fastify>
  [Runtime.Node]: NodeUpgradeContext<Runtime.Node>
}

/** Contexto de um pedido de upgrade, discriminado por `runtime`. */
export type UpgradeContext<Type extends Runtime = Runtime> = UpgradeContextMap[Type]

/**
 * Handler de upgrade registrado com `adapter.onUpgrade()`. Devolve `true` quando
 * assumiu o pedido; o primeiro `true` encerra a busca. Sem nenhum `true`, o
 * Node destrói o socket e o Bun segue para o roteamento normal (ex.: 426).
 */
export type UpgradeHandler<Type extends Runtime = Runtime> = (context: UpgradeContext<Type>) => boolean | Promise<boolean>
