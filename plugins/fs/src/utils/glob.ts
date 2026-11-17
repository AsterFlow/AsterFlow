import { readdir } from 'fs/promises'
import { extname, join } from 'path'

const ROUTE_FILE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx'])

/** Lista recursivamente os arquivos de `dirPath`. */
export async function getFilesRecursively(dirPath: string): Promise<string[]> {
  const dirents = await readdir(dirPath, { withFileTypes: true })
  const files = await Promise.all(dirents.map((dirent) => {
    const path = join(dirPath, dirent.name)
    return dirent.isDirectory() ? getFilesRecursively(path) : path
  }))
  return files.flat()
}

/** Arquivos de rota (`.ts/.tsx/.js/.jsx`, sem `.d.ts`) em ordem estável. */
export async function listRouteFiles(routesDir: string): Promise<string[]> {
  const files = await getFilesRecursively(routesDir)
  return files.filter((file) => ROUTE_FILE_EXTENSIONS.has(extname(file)) && !file.endsWith('.d.ts')).sort()
}
