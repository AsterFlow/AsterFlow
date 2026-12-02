import type { Logger } from 'asterflow'

/** Options of {@link generateRouteManifest}: source of the routes, manifest destination and logger. */
export interface GenerateRouteManifestOptions {
  /** Directory with the route files (e.g. `src/routes`). */
  routesDir: string
  /** Generated manifest (e.g. `src/routes.gen.ts`). */
  outFile: string
  /** Logger of the warnings; without it (the CLI runs without an app) the warnings go to the `console`. */
  logger?: Pick<Logger, 'warn'>
}

/** Manifest entry: import alias and route file path. */
export interface RouteManifestEntry {
  /** Identifier used in the generated `import` (e.g. `Route0`). */
  alias: string
  /** Absolute path of the route file. */
  file: string
}
