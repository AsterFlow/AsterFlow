import type { AdapterDefinition } from '../types/registry'

export const ADAPTER_REGISTRY: Record<string, AdapterDefinition> = {
  bun: { id: 'bun', label: 'Bun (native Bun.serve)' },
  node: { id: 'node', label: 'Node.js (native http)' }
}

export const ADAPTER_IDS = Object.keys(ADAPTER_REGISTRY)
