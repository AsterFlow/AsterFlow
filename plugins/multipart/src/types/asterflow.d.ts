import type { DefaultMethodProps, MergeProps, MethodProps } from '@asterflow/router'
import type { InferMultipartRequestFragment } from './inferRequest'
import type { MultipartFields, MultipartFile, MultipartResult } from './multipart'

/**
 * Fallback ambiente para rotas sem `.multipart(...)`: opcionais.
 */
declare module '@asterflow/request' {
  interface AsterRequest {
    /** Campos texto. Só definido em `multipart/form-data`. */
    body?: Record<string, string | string[]>
    /** Arquivos processados. Só definido em `multipart/form-data`. */
    files?: MultipartFile[]
    /** Metadados de parsing. Só definido em `multipart/form-data`. */
    multipartMetadata?: MultipartResult['metadata']

    getFile?(fieldName: string): MultipartFile | undefined
    getFiles?(fieldName?: string): MultipartFile[]
    hasFiles?(): boolean
    getFilesByType?(mimeType: string): MultipartFile[]
    /** Salva todos os arquivos em `directory`. Retorna os caminhos. */
    saveAll?(directory: string): Promise<string[]>
    /** Remove temporários do disco. Idempotente. */
    cleanupMultipart?(): Promise<void>
  }
}

/** `.multipart(schema)` no builder (some após `.handler(...)`, como os demais elos). */
declare module '@asterflow/router' {
  interface RouteExtensions {
    multipart?: MultipartFields
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    multipart<Fields extends MultipartFields>(
      schema: Fields
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferMultipartRequestFragment<Fields> }>>
  }
}
