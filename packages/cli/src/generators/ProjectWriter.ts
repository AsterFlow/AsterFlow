import { existsSync } from 'fs'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import type { GeneratedFile } from '../types/catalog'
import type { ProjectWriterOptions, WriteOutcome, WriteResult } from '../types/generators'

/**
 * Writes generated files. With `overwrite: false` (`add` mode) it never changes a
 * user file: if the content differs, it writes `<file>.example` next to it
 * (an extension other than `.ts`, so it does not become a route nor enter the typecheck).
 */
export class ProjectWriter {
  readonly root: string
  readonly overwrite: boolean
  readonly dryRun: boolean

  constructor(root: string, options: ProjectWriterOptions = {}) {
    this.root = root
    this.overwrite = options.overwrite ?? true
    this.dryRun = options.dryRun ?? false
  }

  async write(file: GeneratedFile): Promise<WriteResult> {
    let path = file.path
    let outcome: WriteOutcome = 'written'
    const target = join(this.root, path)

    if (!this.overwrite && existsSync(target)) {
      if (await readFile(target, 'utf-8') === file.content) return { path, outcome: 'unchanged' }
      path = `${path}.example`
      outcome = 'example'
      const exampleTarget = join(this.root, path)
      if (existsSync(exampleTarget) && await readFile(exampleTarget, 'utf-8') === file.content) return { path, outcome: 'unchanged' }
    }

    if (this.dryRun) return { path, outcome: 'dry-run' }
    await mkdir(dirname(join(this.root, path)), { recursive: true })
    await writeFile(join(this.root, path), file.content)
    return { path, outcome }
  }

  async writeAll(files: readonly GeneratedFile[]): Promise<WriteResult[]> {
    const results: WriteResult[] = []
    for (const file of files) results.push(await this.write(file))
    return results
  }
}
