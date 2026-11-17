import { existsSync, readdirSync, readFileSync } from 'fs'
import { join, resolve } from 'path'

export const repoRoot = resolve(import.meta.dir, '..')
export const publishDir = join(repoRoot, 'publish')

type Dependencies = Record<string, string>

export interface PackageManifest {
  name: string
  version: string
  dependencies?: Dependencies
  devDependencies?: Dependencies
  peerDependencies?: Dependencies
}

export interface PublishedPackage {
  path: string
  manifest: PackageManifest
}

export const isInternal = (name: string): boolean => name === 'asterflow' || name.startsWith('@asterflow/')

/** Pacotes gerados pelo build em `publish/<pkg>` (ignora `publish/node_modules`, que não tem manifesto). */
export function readPublishedPackages(): PublishedPackage[] {
  if (!existsSync(publishDir)) return []

  return readdirSync(publishDir)
    .map((entry) => join(publishDir, entry))
    .filter((path) => existsSync(join(path, 'package.json')))
    .map((path) => ({ path, manifest: JSON.parse(readFileSync(join(path, 'package.json'), 'utf-8')) }))
}
