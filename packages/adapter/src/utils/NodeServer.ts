import { createNodeRequest, Request } from '@asterflow/request'
import type { IncomingMessage, Server, ServerOptions } from 'http'
import type { Duplex } from 'stream'
import type { Adapter } from '../controllers/Adapter'
import type { CloseOptions, Runtime, ServerHandle } from '../types/adapter'

type NodeRuntime = Runtime.Node | Runtime.Express | Runtime.Fastify

/** Resposta crua para um upgrade que nenhum handler assumiu (o socket não passou pelo HTTP do Node). */
const UPGRADE_REQUIRED = 'HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'

/** Ciclo de vida de um `http.Server` compartilhado pelos adapters Node, Express e Fastify. */
export class NodeServer {
  /**
   * Classe só com estáticos. O construtor explícito, chamado uma vez no
   * carregamento, existe porque a cobertura de funções do Bun conta o
   * construtor implícito como função nunca chamada (ver core-fixes.md).
   */
  constructor() {}
  // Só para a cobertura de funções do JSC/bun: sem uma instância, o construtor (classe só
  // com statics) conta como função nunca chamada. Não remover (ver .handoff/core-fixes.md).
  static { void new NodeServer() }

  /**
   * Opções do `http.createServer` do adapter Node. No Node com
   * `shouldUpgradeCallback` (24.9+), só vira evento `'upgrade'` o pedido que
   * um handler pode assumir: com handlers registrados e protocolo diferente de
   * `h2c` (o `curl --http2` o envia em HTTP puro). O resto segue o roteamento
   * normal, como no Bun. Versões sem a opção a ignoram.
   */
  static serverOptions<Type extends NodeRuntime>(adapter: Adapter<Type>): ServerOptions {
    const options = {
      shouldUpgradeCallback: (request: IncomingMessage) => adapter.upgrades.size > 0 && !NodeServer.isH2c(request)
    }
    return options as ServerOptions
  }

  /** `true` para `Upgrade: h2c` (HTTP/2 em texto puro, que o framework não trata como upgrade). */
  static isH2c(request: IncomingMessage): boolean {
    return /^\s*h2c\s*$/i.test(String(request.headers.upgrade ?? ''))
  }

  /**
   * `ServerHandle` de um `http.Server`. `stop` fecha o servidor (conexões
   * ociosas já) e desliga o listener de upgrade. Com `force`, destrói todo
   * socket aceito, inclusive pedidos em andamento e sockets promovidos
   * (o `closeAllConnections()` do `node:http` do Bun não derruba pedidos em
   * andamento, por isso os sockets são rastreados aqui).
   * `close`: fechamento próprio do framework (ex.: `fastify.close()`).
   */
  static handle<Type extends NodeRuntime>(
    adapter: Adapter<Type>,
    server: Server,
    close: () => Promise<void> = () => NodeServer.closeServer(server)
  ): ServerHandle<Type> {
    const detach = NodeServer.bindUpgrades(adapter, server)
    const sockets = new Set<Duplex>()
    const track = (socket: Duplex) => {
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
    }
    server.on('connection', track)

    return {
      server,
      async stop({ force, graceMs = Infinity }: CloseOptions) {
        detach()
        const closing = close()
        const destroyAll = () => {
          server.closeAllConnections()
          for (const socket of sockets) socket.destroy()
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        if (force) destroyAll()
        else {
          server.closeIdleConnections()
          // `graceMs` finito: depois do prazo, as conexões restantes caem como em `force`.
          if (Number.isFinite(graceMs)) timer = setTimeout(destroyAll, Math.max(0, graceMs))
        }
        try {
          await closing
        } finally {
          clearTimeout(timer)
          server.off('connection', track)
        }
      }
    }
  }

  /**
   * Liga o evento `'upgrade'` aos handlers do app. O listener só é anexado
   * quando existe handler (sem ele o Node mantém o comportamento padrão),
   * inclusive se o primeiro for registrado depois do `listen()`. Um upgrade
   * que nenhum handler assumir recebe `426 Upgrade Required` (com
   * `Connection: close`) antes de o socket fechar; um handler que lançar tem o
   * socket destruído. Diferença do Bun: lá um upgrade não assumido segue para
   * o roteamento normal; no Node isso só vale onde existe `shouldUpgradeCallback`
   * e para `h2c` (ver `serverOptions`).
   */
  static bindUpgrades<Type extends NodeRuntime>(adapter: Adapter<Type>, server: Server): () => void {
    const registry = adapter.upgrades
    const listener = (raw: IncomingMessage, socket: Duplex, head: Buffer) => {
      const request = createNodeRequest(raw, adapter.classes.get(Request))
      // O contexto é o mesmo nos três runtimes (só `runtime` muda); o TS não estreita `Type` genérico.
      const context = { runtime: adapter.runtime, request, raw, socket, head, server } as Parameters<Adapter<Type>['upgrade']>[0]
      adapter.upgrade(context)
        .then((handled) => { if (!handled) NodeServer.refuse(socket) })
        .catch((err: unknown) => {
          if (adapter.logger) adapter.logger.error('Upgrade handler failed', err)
          else console.error('Upgrade handler failed:', err)
          socket.destroy()
        })
    }

    let attached = false
    const attach = () => {
      if (attached || registry.size === 0) return
      attached = true
      server.on('upgrade', listener)
    }

    attach()
    const off = registry.onChange(attach)
    return () => {
      off()
      if (attached) server.off('upgrade', listener)
    }
  }

  /** Responde 426 num socket de upgrade não assumido e o fecha. */
  static refuse(socket: Duplex): void {
    if (socket.writable) socket.end(UPGRADE_REQUIRED, () => socket.destroy())
    else socket.destroy()
  }

  /** `server.close()` como `Promise`; um servidor que já não escutava conta como fechado. */
  static closeServer(server: Server): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      server.close((err?: Error & { code?: string }) => {
        if (err && err.code !== 'ERR_SERVER_NOT_RUNNING') reject(err)
        else resolve()
      })
    })
  }
}
