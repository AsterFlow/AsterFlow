export * from './controllers/Adapter'
export * from './controllers/UpgradeRegistry'
export * from './types/adapter'
export type { AdapterLogger } from './types/logger'
export type { BunListenArgs } from './types/bun'
export type { NodeListenArgs } from './types/node'
import bun from './adapters/bun'
import node from './adapters/node'
import type { AdapterMap } from './types/adapter'

export const adapters: AdapterMap = { bun, node }
