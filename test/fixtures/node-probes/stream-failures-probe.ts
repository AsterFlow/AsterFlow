import { StreamFailures, type FailureResult } from './stream-failures'

const names = 'Bun' in globalThis ? ['bun', 'node'] as const : ['node'] as const
const results: Record<string, FailureResult> = {}
for (const name of names) results[name] = await StreamFailures.run(name)
console.log(JSON.stringify(results))
process.exit(0)
