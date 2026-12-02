import { mergeDefined } from '@asterflow/plugin'
import { MultipartOptions } from '../controllers/MultipartOptions'
import type { MultipartConfig, MultipartFileHandling, MultipartLimits, MultipartValidation, ResolvedMultipartConfig } from '../types/multipart'

/** Default plugin configuration (50MB per body, 10MB per file, 1MB per field). `tempDir` is resolved in `resolveConfig`. */
export const DEFAULT_CONFIG: { limits: Required<MultipartLimits>, fileHandling: Required<Pick<MultipartFileHandling, 'keepInMemory'>>, validation: MultipartValidation } = {
  limits: {
    bodyBytes: 50 * 1024 * 1024,
    fieldNameSize: 100,
    fieldSize: 1024 * 1024,
    fields: 1000,
    fileSize: 10 * 1024 * 1024,
    files: 10,
    parts: 1000
  },
  fileHandling: {
    keepInMemory: true
  },
  validation: {
    allowedMimeTypes: [],
    allowedExtensions: []
  }
}

/**
 * Applies the defaults to `config` (an `undefined` option keeps its default), using `tempDir` when none is given.
 *
 * @throws {TypeError} For an unknown option or an invalid value.
 */
export function resolveConfig(config: MultipartConfig, tempDir: string): ResolvedMultipartConfig {
  MultipartOptions.config(config)
  return {
    limits: mergeDefined(DEFAULT_CONFIG.limits, config.limits),
    fileHandling: mergeDefined({ ...DEFAULT_CONFIG.fileHandling, tempDir }, config.fileHandling),
    validation: mergeDefined(DEFAULT_CONFIG.validation, config.validation)
  }
}
