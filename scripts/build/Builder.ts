import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { cp, mkdir, readdir, rename, rm, writeFile } from 'fs/promises'
import { glob } from 'glob'
import { dirname, join } from 'path'
import { promisify } from 'util'
import type { Workspace, WorkspacePackage } from '../release/Workspace'
import { DEPENDENCY_FIELDS, isCommandOnly, type PackageManifest } from '../utils'
import { Bundler } from './Bundler'
import { Declarations } from './Declarations'

const execFileAsync = promisify(execFile)

export interface BuildOptions {
  /** Build only this package, by npm name or folder. */
  package?: string
  /** Version written to the built manifests; the source manifests are not touched. */
  version?: string
  /** Build even when the packages have different versions. */
  allowVersionMismatch?: boolean
  /** Also pack every built package into `local-packages/`. */
  pack?: boolean
}

/** Builds the packages of the workspace into `publish/<folder>`, ready for `npm publish`. */
export class Builder {
  private readonly bundler: Bundler

  constructor(private readonly workspace: Workspace, private readonly log: (message: string) => void = console.log) {
    this.bundler = new Bundler(workspace.root)
  }

  async build(options: BuildOptions = {}): Promise<void> {
    const packages = options.package ? [this.workspace.find(options.package)] : this.workspace.packages
    const version = options.version ?? (options.allowVersionMismatch ? undefined : this.workspace.version)

    await this.emitDeclarations()
    await this.clean(packages, !options.package)

    const problems: string[] = []
    for (const entry of packages) {
      try {
        await this.buildPackage(entry, version)
        this.log(`Built ${entry.name}@${version ?? entry.manifest.version}`)
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error))
      }
    }
    if (problems.length > 0) throw new Error(problems.join('\n'))

    if (options.pack) for (const entry of packages) await this.pack(entry)
  }

  private async buildPackage(entry: WorkspacePackage, version: string | undefined): Promise<void> {
    const source = this.path(entry.path)
    const target = this.output(entry)
    const dist = join(target, 'dist')

    await this.bundler.bundle(entry, dist, version)
    await writeFile(join(dist, 'cjs/package.json'), JSON.stringify({ type: 'commonjs' }))
    if (!isCommandOnly(entry.manifest)) {
      await writeFile(join(dist, 'mjs/package.json'), JSON.stringify({ type: 'module' }))
      await this.copyDeclarations(entry, join(dist, 'types'))
    }

    for (const asset of ['README.md', 'templates']) {
      if (existsSync(join(source, asset))) await cp(join(source, asset), join(target, asset), { recursive: true })
    }
    await cp(existsSync(join(source, 'LICENSE')) ? join(source, 'LICENSE') : this.path('LICENSE'), join(target, 'LICENSE'))
    await writeFile(join(target, 'package.json'), `${JSON.stringify(this.publishedManifest(entry.manifest, version), null, 2)}\n`)
  }

  private async copyDeclarations(entry: WorkspacePackage, types: string): Promise<void> {
    await cp(this.path('core/dist/types', entry.path, 'src'), types, { recursive: true })
    // tsc does not emit hand-written declarations, such as augmentations.
    const source = this.path(entry.path, 'src')
    for (const file of await glob('**/*.d.ts', { cwd: source })) {
      await mkdir(dirname(join(types, file)), { recursive: true })
      await cp(join(source, file), join(types, file))
    }
    await new Declarations(types, entry.manifest).finish()
  }

  /**
   * Replaces `workspace:` by the caret range of the version being built: an internal
   * dependency may move to a compatible release without this package being republished.
   */
  private publishedManifest(source: PackageManifest, version: string | undefined): PackageManifest {
    const manifest = structuredClone(source)
    manifest.version = version ?? source.version
    for (const field of DEPENDENCY_FIELDS) {
      const dependencies = manifest[field] ?? {}
      for (const [name, range] of Object.entries(dependencies)) {
        if (range.startsWith('workspace:')) dependencies[name] = `^${version ?? this.workspace.find(name).manifest.version}`
      }
    }
    return manifest
  }

  /** `tsc` mirrors the repository under `core/dist/types`. */
  private async emitDeclarations(): Promise<void> {
    this.log('Generating declarations')
    await rm(this.path('core/dist'), { recursive: true, force: true })
    try {
      await execFileAsync(this.path('node_modules/.bin/tsc'), ['-p', 'core/tsconfig.build.json', '--noEmit', 'false'], { cwd: this.workspace.root, maxBuffer: 64 * 1024 * 1024 })
    } catch (error) {
      throw new Error(`tsc failed:\n${(error as { stdout?: string }).stdout ?? error}`, { cause: error })
    }
  }

  private async clean(packages: readonly WorkspacePackage[], everything: boolean): Promise<void> {
    const publish = this.path('publish')
    // `publish/node_modules` holds the links made by scripts/link-local.ts and must survive a rebuild.
    const all = everything && existsSync(publish) ? (await readdir(publish)).filter((entry) => entry !== 'node_modules') : []
    const folders = everything ? all : packages.map(({ folder }) => folder)
    for (const folder of folders) await rm(join(publish, folder), { recursive: true, force: true })
  }

  private async pack(entry: WorkspacePackage): Promise<void> {
    const target = this.output(entry)
    const { stdout } = await execFileAsync('bun', ['pm', 'pack', '--quiet'], { cwd: target })
    const file = stdout.split('\n').map((line) => line.trim()).find((line) => line.endsWith('.tgz'))
    if (!file) throw new Error(`"bun pm pack" did not report a file for ${entry.name}:\n${stdout}`)

    const directory = this.path('local-packages')
    await mkdir(directory, { recursive: true })
    const name = file.split('/').at(-1)!
    await rename(join(target, name), join(directory, name))
    this.log(`Packed ${join(directory, name)}`)
  }

  private output(entry: WorkspacePackage): string {
    return this.path('publish', entry.folder)
  }

  private path(...segments: string[]): string {
    return join(this.workspace.root, ...segments)
  }
}
