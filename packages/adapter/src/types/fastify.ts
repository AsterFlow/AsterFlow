import type { FastifyInstance, FastifyListenOptions } from 'fastify'

/** Arguments of the Fastify adapter's `listen()`. */
export type FastifyListenArgs = [fastify: FastifyInstance, params: FastifyListenOptions, callback?: (err: Error | null, address: string) => void]
