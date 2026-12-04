export * from './controllers/Adapter'
export * from './controllers/UpgradeRegistry'
export * from './types/adapter'
export type { BunListenArgs } from './types/bun'
import bun from './adapters/bun'
import node from './adapters/node'
import type { AdapterMap } from './types/adapter'

export const adapters: AdapterMap = { bun, node }
