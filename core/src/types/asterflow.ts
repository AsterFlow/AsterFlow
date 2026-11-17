import type { AnyAdapter } from '@asterflow/adapter'
import type { Logger } from '../controllers/Logger'
import type { AnyAsterflow, AsterFlowInstance } from '../controllers/Asterflow'

/** Instância com as extensões dos plugins (`.extends()`) aplicadas. */
export type ExtendedAsterflow<AF extends AnyAsterflow> =
  AF extends AsterFlowInstance<infer Def> ? AF & Def['extension'] : AF

export type AsterFlowOptions<Drive extends AnyAdapter> = {
  driver?: Drive
  /** Logger raiz; adapter e plugins recebem filhos dele. Aceita subclasses de `Logger`. */
  logger?: Logger
  /**
   * Limite do corpo do pedido em bytes (padrão: sem limite). Aplicado durante
   * a leitura (inclusive chunked) por `getBody()` nos adapters Node e Bun e
   * por `getBodyStream()` em todos; acima dele a rota responde 413
   * (`PAYLOAD_TOO_LARGE`). Express/Fastify entregam o corpo já parseado pelo
   * próprio framework: limite-o lá (`express.json({ limit })`, `bodyLimit`).
   */
  maxBodyBytes?: number
  /**
   * Drenagem do upload depois de um 413 (`getBody()` e `getBodyStream()`), por
   * app. Precedência: esta opção > static `drainCap`/`drainTimeoutMs` de uma
   * subclasse de `Request` registrada no app > padrão de processo.
   * O padrão de processo depende do runtime: Bun usa `BodyLimit.drainCap = 0`
   * (cancela na hora) e `BodyLimit.drainTimeoutMs = 1000`; Node/Express/Fastify
   * usam `IncomingBody.drainLimit = 64 KiB` e `IncomingBody.drainGraceMs = 1000`.
   * Para o mesmo comportamento em todos os adapters, defina `drainCap` aqui.
   *
   * `maxBufferBytes`: teto de bufferização de `getBody({ maxBytes })` quando
   * não há `maxBodyBytes`. Com ele, a leitura (memoizada) usa esse teto e
   * `maxBytes` vira checagem depois da leitura: a rejeição por chamada não é
   * memoizada e um `getBody()` seguinte resolve. Ignorado com `maxBodyBytes`.
   */
  body?: { drainCap?: number, drainTimeoutMs?: number, maxBufferBytes?: number }
  /**
   * Padrão de `request.getOrigin()`: `true` confia em `Forwarded`/
   * `X-Forwarded-Proto`/`X-Forwarded-Host`. Só ligue atrás de um proxy que
   * reescreve esses cabeçalhos. `getOrigin({ trustProxy })` na chamada vence.
   */
  trustProxy?: boolean
}
