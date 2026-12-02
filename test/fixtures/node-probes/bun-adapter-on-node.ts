import { AsterFlow } from '../../../core/src/index'
import { adapters } from '../../../packages/adapter/src/index'

const message = await new AsterFlow({ driver: adapters.bun }).listen({ port: 0 }).then(() => 'listening', (err: Error) => err.message)
console.log(JSON.stringify(message))
