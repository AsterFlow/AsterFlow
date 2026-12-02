import type { Runtime } from './adapter'

/** Runtimes served by a Node `http.Server` (via `NodeServer`). */
export type NodeRuntime = Runtime.Node | Runtime.Express | Runtime.Fastify
