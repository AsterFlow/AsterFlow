/** `http.Server.listen` callback used by the Express adapter. */
export type ListenCallback = (err?: Error) => void

/** Overloads accepted by the Express adapter `listen()` (mirror `app.listen`). */
export type ExpressListenArgs =
  | [port: number, hostname: string, backlog: number, callback?: ListenCallback]
  | [port: number, hostname: string, callback?: ListenCallback]
  | [port: number, callback?: ListenCallback]
  | [path: string, callback?: ListenCallback]

/** Minimal structural shape of Express's internal router, used to detect mounted body parsers. */
export interface ExpressRouterShape {
  /** Internal router of the app (Express 5). */
  router?: {
    /** Mounted middleware layers. */
    stack?: Array<{
      /** Name of the middleware function. */
      name?: string
    }>
  }
}
