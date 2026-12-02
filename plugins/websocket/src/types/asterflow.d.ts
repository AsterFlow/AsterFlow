import type { AnySchema, DefaultMethodProps, MethodProps, MiddlewareOutput } from '@asterflow/router'
import type { AnyWebSocketRouteOptions, WebSocketParams, WebSocketRouteOptions } from './websocket'

/** `.ws({...})` on the builder (removed after `.handler(...)`, like the other chain links). */
declare module '@asterflow/router' {
  interface RouteExtensions {
    ws?: AnyWebSocketRouteOptions
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    ws<
      const S extends AnySchema | undefined = undefined,
      Data extends object = Record<string, unknown>
    >(
      options: WebSocketRouteOptions<S, WebSocketParams<Props['path']>, Data, MiddlewareOutput<Props['middlewares']> & Record<string, unknown>>
    ): MethodClass<Props>
  }
}
