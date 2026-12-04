import type { AsterResponse, ResponseClient } from '@asterflow/response'
import type { ServeOptions as BunServeOptions } from 'bun'

/** Options accepted by `Bun.serve`, used by the Bun adapter. */
export type ServeOptions = Parameters<typeof Bun.serve<unknown>>[0]

/** Distributive `Omit`: the plain one would collapse the union (unix | hostname) and require a cast in `Bun.serve`. */
type BunOptions = BunServeOptions extends infer Option ? Option extends unknown ? Omit<Option, 'fetch'> : never : never

/** Arguments of the Bun adapter's `listen()`. */
export type BunListenArgs = [options: BunOptions, callback?: (err: Error | null) => void]

/** Converts the final response to the Fetch API. */
export type Sender = (response: AsterResponse, client: ResponseClient) => Response | Promise<Response>
