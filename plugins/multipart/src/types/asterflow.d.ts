import type { DefaultMethodProps, MergeProps, MethodProps } from '@asterflow/router'
import type { InferMultipartRequestFragment } from './inferRequest'
import type { MultipartFields, MultipartFile, MultipartResult, SaveAllOptions } from './multipart'

/**
 * Ambient fallback for routes without `.multipart(...)`: optional.
 */
declare module '@asterflow/request' {
  /** Multipart extensions of the request. */
  interface AsterRequest {
    /** Text fields. Only set on `multipart/form-data`. */
    body?: Record<string, string | string[]>
    /** Processed files. Only set on `multipart/form-data`. */
    files?: MultipartFile[]
    /** Parsing metadata. Only set on `multipart/form-data`. */
    multipartMetadata?: MultipartResult['metadata']

    /** First file of the `fieldName` field. */
    getFile?(fieldName: string): MultipartFile | undefined
    /** Files of the `fieldName` field (or all of them). */
    getFiles?(fieldName?: string): MultipartFile[]
    /** Whether the request contains files. */
    hasFiles?(): boolean
    /** Files with the given MIME type. */
    getFilesByType?(mimeType: string): MultipartFile[]
    /** Saves every file into `directory` without overwriting (a taken name gets a suffix). Returns the paths. */
    saveAll?(directory: string, options?: SaveAllOptions): Promise<string[]>
    /** Removes temporary files from disk. Idempotent. */
    cleanupMultipart?(): Promise<void>
  }
}

/** `.multipart(schema)` on the builder (gone after `.handler(...)`, like the other links). */
declare module '@asterflow/router' {
  /** Multipart route extensions. */
  interface RouteExtensions {
    /** Multipart schema of the route. */
    multipart?: MultipartFields
  }

  /** Route builder with `.multipart(...)`. */
  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    /** Declares the multipart schema of the route. */
    multipart<Fields extends MultipartFields>(
      schema: Fields
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferMultipartRequestFragment<Fields> }>>
  }
}
