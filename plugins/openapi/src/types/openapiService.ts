import type { OpenApiService } from '../controllers/OpenApiService'
import type { OpenApiConfig, OpenApiRouteSource, ResolvedOpenApiOptions } from './openapi'

/** What the service needs from the app: the route list and, optionally, the plugin context. */
export interface OpenApiRouteProvider {
  routes: { list(): readonly OpenApiRouteSource[] }
  /** Context of an installed plugin (`app.plugin(name)`): used to infer the `@asterflow/csrf` header. */
  plugin?(name: string): Record<string, unknown> | undefined
}

/** Endpoint served by the plugin: JSON document or docs UI. */
export type Endpoint = 'json' | 'docs'

/**
 * Plugin context as `onRequest` sees it: the user config plus the
 * service, kept (non-enumerable) at `OpenApiService.CONTEXT_KEY`.
 */
export type OpenApiContext = OpenApiConfig & { readonly [OpenApiService.CONTEXT_KEY]?: OpenApiService }

/** Already resolved authorization callback (always present). */
export type Authorize = NonNullable<ResolvedOpenApiOptions['authorize']>

/** Already serialized body of an endpoint, with the matching ETag. */
export interface Payload {
  body: string
  etag: string
  length: number
}
