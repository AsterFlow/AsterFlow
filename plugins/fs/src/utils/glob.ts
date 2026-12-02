import { readdir } from 'fs/promises'
import { join } from 'path'
import { ROUTE_FILE_EXTENSION } from './format'

/** Recursively lists the files under `dirPath`. */
export async function getFilesRecursively(dirPath: string): Promise<string[]> {
  const dirents = await readdir(dirPath, { withFileTypes: true })
  const files = await Promise.all(dirents.map((dirent) => {
    const path = join(dirPath, dirent.name)
    return dirent.isDirectory() ? getFilesRecursively(path) : path
  }))
  return files.flat()
}

/** Route files (`.ts/.tsx/.js/.jsx`, excluding `.d.ts`) in a stable order. */
export async function listRouteFiles(routesDir: string): Promise<string[]> {
  const files = await getFilesRecursively(routesDir)
  return files.filter((file) => ROUTE_FILE_EXTENSION.test(file) && !file.endsWith('.d.ts')).sort()
}
