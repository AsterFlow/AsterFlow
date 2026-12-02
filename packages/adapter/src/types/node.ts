import type { ListenOptions } from 'net'

/** Arguments of the Node adapter's `listen()`. */
export type NodeListenArgs = [options: ListenOptions, callback?: (err: Error | null) => void]
