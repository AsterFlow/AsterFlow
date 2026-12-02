export * from './controllers/Adapter'
export * from './controllers/UpgradeRegistry'
export * from './types/adapter'
export type { AdapterLogger } from './types/logger'
/** @internal Opt-in tracing shared with the core and the benchmarks; not covered by semver. */
export { TRACE_ENABLED, tracer, traceSpan } from './utils/trace'
export type { BunListenArgs } from './types/bun'
export type { ExpressListenArgs } from './types/express'
export type { FastifyListenArgs } from './types/fastify'
export type { NodeListenArgs } from './types/node'
import bun from './adapters/bun'
import express from './adapters/express'
import fastify from './adapters/fastify'
import node from './adapters/node'
import type { AdapterMap } from './types/adapter'

export const adapters: AdapterMap = { bun, fastify, node, express }
