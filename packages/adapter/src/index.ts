export * from './controllers/Adapter'
export * from './controllers/UpgradeRegistry'
export * from './types/adapter'
import bun from './adapters/bun'
import express from './adapters/express'
import fastify from './adapters/fastify'
import node from './adapters/node'
import type { Adapter } from './controllers/Adapter'
import type { Runtime } from './types/adapter'

export const adapters: { [K in Runtime]: Adapter<K> } = { bun, fastify, node, express }
