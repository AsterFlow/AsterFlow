import { afterAll } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const created = new Set<string>()

// `bunfig.toml` preloads this file, so the hook runs after the last test file.
// (In a module imported by the tests it would run after the first one that imports it.)
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true })
})

/**
 * Creates a temporary directory that is removed when the tests end.
 *
 * @param prefix - Start of the directory name, e.g. `asterflow-static-`.
 * @returns Absolute path of the new directory.
 */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  created.add(dir)
  return dir
}
