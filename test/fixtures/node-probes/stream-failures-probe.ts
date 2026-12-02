import { StreamFailures, type FailureResult } from './stream-failures'

const names = 'Bun' in globalThis ? ['bun', 'node', 'express', 'fastify'] as const : ['node', 'express', 'fastify'] as const
const results: Record<string, FailureResult> = {}
for (const name of names) results[name] = await StreamFailures.run(name)
console.log(JSON.stringify(results))
process.exit(0)
