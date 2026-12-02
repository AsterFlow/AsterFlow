/**
 * Runtimes an `AsterRequest` can come from. Declared here, at the bottom of the
 * dependency graph, and re-exported by `@asterflow/adapter`.
 */
export enum Runtime {
  Bun = 'bun',
  Express = 'express',
  Node = 'node',
  Fastify = 'fastify',
}
