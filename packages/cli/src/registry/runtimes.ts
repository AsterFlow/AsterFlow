import type { RuntimeDefinition } from '../types/registry'

export const RUNTIMES: Record<string, RuntimeDefinition> = {
  bun: { id: 'bun', label: 'Bun (native Bun.serve)' },
  node: { id: 'node', label: 'Node.js (native http)' }
}

export const RUNTIME_IDS = Object.keys(RUNTIMES)
