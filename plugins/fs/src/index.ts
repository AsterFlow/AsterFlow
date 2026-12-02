import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import { FsRoutingRuntime } from './controllers/FsRoutingRuntime'
import type { FsRoutingConfig } from './types/plugin'
/** Side effect: makes sure the global `__ASTERFLOW_ROUTES__` augmentation reaches index.d.ts. */
import './types/plugin'
import * as codegen from './utils/codegen'
import * as format from './utils/format'
import * as glob from './utils/glob'
import * as loader from './utils/loader'

export type { GenerateRouteManifestOptions } from './types/codegen'

/** Grouped public API of file-based routing. */
export class FsRoutes {
  /** Checks whether the value is a route (`Router`/`Method`). */
  static readonly isRoute = loader.isRoute
  /** Dynamically loads (`import()`) the routes of a directory. */
  static readonly load = loader.loadRoutesFromDir
  /** Generates the static route manifest (bundler-safe). */
  static readonly generateManifest = codegen.generateRouteManifest
  /** Source of the static route manifest, without writing it (used by `asterflow generate --check`). */
  static readonly renderManifest = codegen.renderRouteManifest
  /** Detects `export default` in source code. */
  static readonly hasDefaultExport = codegen.hasDefaultExport
  /** Converts the path of a route file into a URL (`$id` -> `:id`). */
  static readonly pathToUrl = format.transformPathToUrl
  /** Lists the route files of a directory. */
  static readonly listFiles = glob.listRouteFiles
  /** Recursively lists the files of a directory. */
  static readonly listFilesRecursively = glob.getFilesRecursively
  /** Removes group segments (`(protected)`) from a path. */
  static readonly stripRouteGroups = format.stripRouteGroups
}

export const fsRoutingPlugin = Plugin
  .create({ name: 'fs-routing', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<FsRoutingConfig>({})
  .extends(({ instance, logger }) => ({
    /** Registers a route list; invalid entries are skipped with a warning. */
    registerRoutes(routes: readonly unknown[]) {
      FsRoutingRuntime.registerRoutes(instance, logger, routes)
    }
  }))
  .on('beforeInitialize', (args) => FsRoutingRuntime.register(args))

export default fsRoutingPlugin
