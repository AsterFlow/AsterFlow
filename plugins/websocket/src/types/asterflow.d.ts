import type { AnySchema, DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { AnyWebSocketRouteOptions, WebSocketParams, WebSocketRouteOptions } from './websocket'

/** `.ws({...})` no builder (some após `.handler(...)`, como os demais elos). */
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
      options: WebSocketRouteOptions<S, WebSocketParams<Props['path']>, Data>
    ): MethodClass<Props>
  }
}
