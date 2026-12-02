/** Result of the project name validation. */
export type ValidateProjectNameResult =
  | { valid: true }
  | { valid: false, problems: string[] }

/** Package metadata returned by the npm registry. */
export interface PackageMeta {
  versions?: Record<string, unknown>
  'dist-tags'?: { latest?: string }
}
