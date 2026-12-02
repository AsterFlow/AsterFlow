import { FsRoutes } from '@asterflow/fs'
import { existsSync, readFileSync, watch } from 'fs'
import { mkdir, writeFile } from 'fs/promises'
import { dirname, join, relative, resolve } from 'path'
import { log } from '../utils/log'
import type ts from 'typescript'
import type { GenerateOptions } from '../types/commands'
import type { GenerateWatchHandle, RouteTypeManifest } from '../types/typegen'
import type { RouteTypeExtractor } from '../typegen/RouteTypeExtractor'

const DEFAULT_ROUTES_DIR = 'src/routes'
const DEFAULT_OUT_FILE = 'src/routes.gen.ts'

export async function runGenerate({ directory, out, watch: watchMode, types = false, check = false, tsconfig }: GenerateOptions): Promise<GenerateWatchHandle | undefined> {
  const routesDir = resolve(directory ?? DEFAULT_ROUTES_DIR)
  const outFile = resolve(out ?? DEFAULT_OUT_FILE)
  const typeGen = types ? await RouteTypesStep.create({ routesDir, outFile, tsconfig: tsconfig ? resolve(tsconfig) : RouteTypesStep.findTsconfig(routesDir) }) : undefined

  /** Runs the fs generator; a failure is reported with the routes directory and a hint. */
  const attempt = async <T>(step: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await step()
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const hint = existsSync(routesDir) ? '' : ` (directory not found: create ${DEFAULT_ROUTES_DIR} or pass it as the first argument)`
      log.error(`Failed to generate route manifest from ${routesDir}: ${reason}${hint}`)
      if (!watchMode) process.exitCode = 1
      return undefined
    }
  }

  if (check) {
    const manifest = await attempt(() => FsRoutes.renderManifest({ routesDir, outFile }))
    if (manifest === undefined) return undefined
    const manifestFresh = isUpToDate(outFile, manifest)
    const typesFresh = typeGen ? typeGen.check() : !types
    if (!manifestFresh || !typesFresh) process.exitCode = 1
    return undefined
  }

  const run = async (): Promise<void> => {
    await typeGen?.write()
    await attempt(async () => {
      await FsRoutes.generateManifest({ routesDir, outFile })
      log.success(`Generated ${relative(process.cwd(), outFile)}`)
    })
  }

  await run()

  if (!watchMode) return undefined

  const watchDir = typeGen ? dirname(outFile) : routesDir
  log.info(`Watching ${watchDir} for changes...`)

  let pending: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> | undefined
  const watcher = watch(watchDir, { recursive: true }, (_event, file) => {
    // The generated files themselves do not trigger a new generation.
    if (file && /\.gen\.ts$/.test(String(file))) return
    clearTimeout(pending)
    pending = setTimeout(() => { running = run() }, 100)
  })
  return {
    async close() {
      clearTimeout(pending)
      watcher.close()
      await running
    }
  }
}

/** Compares `file` with what would be generated and reports the result. */
function isUpToDate(file: string, expected: string): boolean {
  const name = relative(process.cwd(), file)
  const current = existsSync(file) ? readFileSync(file, 'utf-8') : undefined
  if (current === expected) {
    log.success(`${name} is up to date`)
    return true
  }
  log.error(`${name} is ${current === undefined ? 'missing' : 'stale'}: run \`asterflow generate\`${current === undefined ? ' (--check is for projects that commit the file)' : ''}`)
  return false
}

/** Response types step of `generate`: runs the `RouteTypeExtractor` and writes `routes.types.gen.ts`. */
class RouteTypesStep {
  readonly #extractor: RouteTypeExtractor
  readonly #file: string
  readonly #render: (manifest: RouteTypeManifest) => string
  /** Previous program (incremental watch). */
  #program: ts.Program | undefined

  private constructor(extractor: RouteTypeExtractor, file: string, render: (manifest: RouteTypeManifest) => string) {
    this.#extractor = extractor
    this.#file = file
    this.#render = render
  }

  /** Nearest `tsconfig.json`, walking up from the routes directory. */
  static findTsconfig(from: string): string | undefined {
    for (let dir = from; ; dir = dirname(dir)) {
      const candidate = join(dir, 'tsconfig.json')
      if (existsSync(candidate)) return candidate
      if (dirname(dir) === dir) return undefined
    }
  }

  /** `undefined` when `typescript` is not installed (only warns; the fs manifest goes on). */
  static async create({ routesDir, outFile, tsconfig }: { routesDir: string, outFile: string, tsconfig: string | undefined }): Promise<RouteTypesStep | undefined> {
    if (!tsconfig || !existsSync(tsconfig)) {
      log.warn(`Skipping response types: ${tsconfig ?? 'tsconfig.json'} not found (pass --tsconfig)`)
      return undefined
    }
    try {
      const { RouteTypeExtractor } = await import('../typegen/RouteTypeExtractor')
      const { RouteTypeManifestFile } = await import('../typegen/RouteTypeManifestFile')
      const extractor = new RouteTypeExtractor({ tsconfig, root: dirname(tsconfig), routesDir })
      return new RouteTypesStep(extractor, join(dirname(outFile), RouteTypeManifestFile.fileName), RouteTypeManifestFile.render)
    } catch (error) {
      log.warn(`Skipping response types: install \`typescript\` to generate them (${error instanceof Error ? error.message : String(error)})`)
      return undefined
    }
  }

  /** Current manifest content (prints the diagnostics with file:line). */
  #generate(): string {
    const { program, manifest, diagnostics, timings } = this.#extractor.run(this.#program)
    this.#program = program
    for (const { source, message } of diagnostics) log.warn(`${source}: ${message}`)
    log.info(`Response types: ${manifest.routes.length} routes (program ${Math.round(timings.program)} ms, extract ${Math.round(timings.extract)} ms)`)
    return this.#render(manifest)
  }

  async write(): Promise<void> {
    try {
      const content = this.#generate()
      await mkdir(dirname(this.#file), { recursive: true })
      await writeFile(this.#file, content)
      log.success(`Generated ${relative(process.cwd(), this.#file)}`)
    } catch (error) {
      RouteTypesStep.#fail(error)
    }
  }

  /** `true` when the existing file is up to date. */
  check(): boolean {
    try {
      return isUpToDate(this.#file, this.#generate())
    } catch (error) {
      RouteTypesStep.#fail(error)
      return false
    }
  }

  static #fail(error: unknown): void {
    log.error(`Failed to generate response types: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
