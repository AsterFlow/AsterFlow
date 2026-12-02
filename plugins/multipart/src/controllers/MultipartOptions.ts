import { assertKnownOptions } from '@asterflow/plugin'
import type { MultipartConfig, MultipartFieldCriteria, MultipartFields, MultipartLimits } from '../types/multipart'

const LIMITS: readonly (keyof MultipartLimits)[] = ['bodyBytes', 'fieldNameSize', 'fieldSize', 'fields', 'fileSize', 'files', 'parts']
const CRITERIA: readonly (keyof MultipartFieldCriteria)[] = ['mimeTypes', 'extensions', 'maxSize', 'required', 'multiple']

/**
 * Validation of the plugin options at `listen()` and of the `.multipart()` criteria when
 * the route is declared (internal, not exported by the package).
 */
export class MultipartOptions {
  /** @throws {TypeError} Naming the option, what it accepts and what it received. */
  static config(config: MultipartConfig): void {
    const { limits = {}, fileHandling = {}, validation = {} } = config
    const limitHint = Object.fromEntries(LIMITS.map((name) => [name, `limits.${name}`]))
    assertKnownOptions('multipart', config, ['limits', 'fileHandling', 'validation'], limitHint)

    MultipartOptions.#object('limits', limits)
    assertKnownOptions('multipart: limits', limits, LIMITS)
    for (const name of LIMITS) MultipartOptions.#size(`limits.${name}`, limits[name])

    MultipartOptions.#object('fileHandling', fileHandling)
    assertKnownOptions('multipart: fileHandling', fileHandling, ['keepInMemory', 'tempDir'])
    MultipartOptions.#type('fileHandling.keepInMemory', fileHandling.keepInMemory, 'boolean')
    MultipartOptions.#type('fileHandling.tempDir', fileHandling.tempDir, 'string')

    MultipartOptions.#object('validation', validation)
    assertKnownOptions('multipart: validation', validation, ['allowedMimeTypes', 'allowedExtensions', 'validator'])
    MultipartOptions.#strings('validation.allowedMimeTypes', validation.allowedMimeTypes)
    MultipartOptions.#strings('validation.allowedExtensions', validation.allowedExtensions)
    MultipartOptions.#type('validation.validator', validation.validator, 'function')
  }

  /** @throws {TypeError} Like `config`, for the criteria of a route. */
  static fields(fields: MultipartFields): void {
    MultipartOptions.#object('.multipart() criteria', fields)
    for (const [field, criteria] of Object.entries(fields)) {
      const where = `.multipart() field "${field}"`
      MultipartOptions.#object(where, criteria)
      assertKnownOptions(`multipart: ${where}`, criteria, CRITERIA)
      MultipartOptions.#strings(`${where}: mimeTypes`, criteria.mimeTypes)
      MultipartOptions.#strings(`${where}: extensions`, criteria.extensions)
      MultipartOptions.#size(`${where}: maxSize`, criteria.maxSize)
      MultipartOptions.#type(`${where}: required`, criteria.required, 'boolean')
      MultipartOptions.#type(`${where}: multiple`, criteria.multiple, 'boolean')
    }
  }

  static #size(name: string, value: unknown): void {
    if (value === undefined || value === Infinity || (Number.isSafeInteger(value) && (value as number) >= 0)) return
    throw new TypeError(`multipart: ${name} must be an integer >= 0 or Infinity (received ${MultipartOptions.#show(value)})`)
  }

  static #strings(name: string, value: unknown): void {
    if (value === undefined || (Array.isArray(value) && value.every((item) => typeof item === 'string'))) return
    throw new TypeError(`multipart: ${name} must be an array of strings (received ${MultipartOptions.#show(value)})`)
  }

  static #type(name: string, value: unknown, type: 'boolean' | 'string' | 'function'): void {
    if (value === undefined || typeof value === type) return
    throw new TypeError(`multipart: ${name} must be a ${type} (received ${MultipartOptions.#show(value)})`)
  }

  static #object(name: string, value: unknown): void {
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return
    throw new TypeError(`multipart: ${name} must be an object (received ${MultipartOptions.#show(value)})`)
  }

  /** Text is quoted, so that `"10"` and `10` can be told apart. */
  static #show(value: unknown): string {
    return typeof value === 'string' ? JSON.stringify(value) : String(value)
  }
}
