/** Body a web framework may have parsed before AsterFlow (Express, Fastify). */
export interface FrameworkBody {
  /** Parsed body; `undefined` or `null` when no parser handled the request. */
  body: unknown
  /** Raw body kept by a middleware, used to measure an already parsed one. */
  rawBody?: unknown
}

/** Express request with the optional `rawBody` kept by middlewares. */
export interface RawBodyCarrier {
  rawBody?: unknown
}
