import validateNpmPackageName from 'validate-npm-package-name'
import type { ValidateProjectNameResult } from '../types/helpers'

export function validateProjectName(name: string): ValidateProjectNameResult {
  const validation = validateNpmPackageName(name)
  if (validation.validForNewPackages) return { valid: true }

  return {
    valid: false,
    problems: [...(validation.errors ?? []), ...(validation.warnings ?? [])]
  }
}

/** Valid npm name derived from a folder name (`My App` -> `my-app`). */
export function projectNameFrom(folder: string): string {
  const slug = folder.toLowerCase().normalize('NFKD').replace(/\p{Mark}/gu, '').replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '')
  return validateProjectName(slug).valid ? slug : 'my-asterflow-app'
}
