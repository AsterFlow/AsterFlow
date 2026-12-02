import { existsSync } from 'fs'
import { readFile, writeFile } from 'fs/promises'
import { join } from 'path'

// `__dirname`, not `import.meta.url`: the published `bin` is a CommonJS bundle
// (`dist/cjs/index.cjs`), where `import.meta.url` is empty. Bun also provides
// `__dirname` when it runs the sources. Both `src/helpers/` and `dist/cjs/` are
// two levels below the package root, where `templates/` lives.
const TEMPLATES_DIR = join(__dirname, '..', '..', 'templates')

/** Copies a static file from `packages/cli/templates/<name>` to `destPath`, verbatim. */
export async function copyTemplate(name: string, destPath: string): Promise<void> {
  await writeFile(destPath, await readFile(join(TEMPLATES_DIR, name), 'utf-8'))
}

/**
 * Creates the `.gitignore` from the template plus `extra` entries. An existing file keeps
 * every rule it has: only the missing entries are appended. `template: false` adds only `extra`.
 */
export async function writeGitignore(destPath: string, extra: readonly string[], { template = true } = {}): Promise<void> {
  const wanted = [...template ? (await readFile(join(TEMPLATES_DIR, 'gitignore'), 'utf-8')).split('\n').filter(Boolean) : [], ...extra]
  const current = existsSync(destPath) ? await readFile(destPath, 'utf-8') : ''
  const missing = wanted.filter((entry) => !isGitignored(current, entry))
  if (missing.length === 0) return
  await writeFile(destPath, `${current}${current === '' || current.endsWith('\n') ? '' : '\n'}${missing.join('\n')}\n`)
}

/** Whether a `.gitignore` already lists `entry` at the root, with or without surrounding slashes. A later negation wins. */
export function isGitignored(gitignore: string, entry: string): boolean {
  let ignored = false
  for (const line of gitignore.split('\n')) {
    const negated = line.startsWith('!')
    const rule = line.slice(negated ? 1 : 0).trim().replace(/^\/|\/$/g, '')
    if (rule === entry || rule === `${entry}*`) ignored = !negated
  }
  return ignored
}
