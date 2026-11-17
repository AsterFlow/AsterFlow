import { Mixin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import { unlink } from 'fs/promises'
import { basename, join } from 'path'
import type { MultipartFile } from '../types/multipart'

/**
 * Helpers de arquivo no `Request`, adicionados por mixin **uma vez por app**
 * (antes: 6 closures novas por requisição via `request.extend`). Leem `this.files`,
 * publicado pelo plugin; em requisições sem multipart operam sobre lista vazia.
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

  /** Salva todos os arquivos em `directory` (só o nome-base: `../` do cliente não escapa do diretório). */
  async saveAll(directory: string): Promise<string[]> {
    return Promise.all((this.files ?? []).map(async (file) => {
      const path = join(directory, basename(file.filename))
      await file.save(path)
      return path
    }))
  }

  /** Remove temporários do disco. Idempotente (best-effort). */
  async cleanupMultipart(): Promise<void> {
    await Promise.all((this.files ?? []).map((file) => file.tempPath && unlink(file.tempPath).catch(() => {})))
  }
}

