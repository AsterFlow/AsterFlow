import { readdir } from 'fs/promises'
import { join } from 'path'
import { ROUTE_FILE_EXTENSION } from './format'

/** Recursively lists the files under `dirPath` (`readdir` with `recursive`; `parentPath` is `path` before Node 20.12). */
export async function getFilesRecursively(dirPath: string): Promise<string[]> {
  const entries = await readdir(dirPath, { withFileTypes: true, recursive: true })
  return entries.filter((entry) => !entry.isDirectory()).map((entry) => join(entry.parentPath ?? (entry as unknown as { path: string }).path, entry.name))
}

/** Route files (`.ts/.tsx/.js/.jsx`, excluding `.d.ts`) in a stable order. */
export async function listRouteFiles(routesDir: string): Promise<string[]> {
  const files = await getFilesRecursively(routesDir)
  return files.filter((file) => ROUTE_FILE_EXTENSION.test(file) && !file.endsWith('.d.ts')).sort()
}
