import { Mixin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import { randomUUID } from 'crypto'
import { mkdir, unlink } from 'fs/promises'
import { basename, extname, join } from 'path'
import type { MultipartFile, SaveAllOptions } from '../types/multipart'

/** Longest file name of the common file systems (ext4, APFS, XFS...). */
const MAX_NAME_BYTES = 255

/**
 * File helpers on `Request`, added by a mixin **once per app**. They read `this.files`,
 * published by the plugin; on non-multipart requests they operate on an empty list.
 */
@Mixin.target(AsterRequest, { name: 'MultipartRequest' })
export class MultipartRequest extends Mixin.of(AsterRequest) {
  getFile(fieldName: string): MultipartFile | undefined {
    return this.files?.find((file) => file.fieldName === fieldName)
  }

  getFiles(fieldName?: string): MultipartFile[] {
    const files = this.files ?? []
    return fieldName ? files.filter((file) => file.fieldName === fieldName) : files
  }

  hasFiles(): boolean {
    return (this.files?.length ?? 0) > 0
  }

  getFilesByType(mimeType: string): MultipartFile[] {
    return (this.files ?? []).filter((file) => file.mimeType === mimeType)
  }

  /**
   * Saves every file into `directory` (base name only: a client `../` cannot escape the directory).
   * Never overwrites: a name already taken, on disk or by another file of the request, gets a random suffix.
   * A name longer than file systems accept is shortened, keeping the extension.
   */
  async saveAll(directory: string, { rename }: SaveAllOptions = {}): Promise<string[]> {
    const files = this.files ?? []
    // First, so that an `EEXIST` below can only mean that the file name is taken.
    if (files.length > 0) await mkdir(directory, { recursive: true })
    return Promise.all(files.map(async (file, index) => {
      const name = MultipartRequest.#safeName(rename ? await rename(file, index) : file.filename)
      for (let path = join(directory, MultipartRequest.#fit(name)); ; path = join(directory, MultipartRequest.#fit(name, `-${randomUUID().slice(0, 8)}`))) {
        try {
          await file.save(path, { overwrite: false })
          return path
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
      }
    }))
  }

  static #safeName(name: string): string {
    // `filename*` may carry an encoded NUL, which no file system accepts.
    const base = basename(name.replaceAll('\0', ''))
    return base === '' || base === '.' || base === '..' ? 'file' : base
  }

  /** `name` with `suffix` before its extension, in at most `MAX_NAME_BYTES` bytes of UTF-8. */
  static #fit(name: string, suffix = ''): string {
    const found = extname(name)
    // An "extension" this long is part of the name.
    const extension = Buffer.byteLength(found) > 32 ? '' : found
    const stem = extension === '' ? name : name.slice(0, -extension.length)
    let room = MAX_NAME_BYTES - Buffer.byteLength(suffix) - Buffer.byteLength(extension)
    let kept = ''
    for (const char of stem) {
      room -= Buffer.byteLength(char)
      if (room < 0) break
      kept += char
    }
    return `${kept}${suffix}${extension}`
  }

  /** Removes temporary files from disk. Idempotent (best-effort). */
  async cleanupMultipart(): Promise<void> {
    await Promise.all((this.files ?? []).map((file) => file.tempPath && unlink(file.tempPath).catch(() => {})))
  }
}

