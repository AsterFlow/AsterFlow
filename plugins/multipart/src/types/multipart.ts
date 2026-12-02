import type { MimeType } from './mime'

/** Per-field upload criteria declared on a route's `multipart` option. */
export interface MultipartFieldCriteria {
  /** Allowed MIME types for this field's file(s). */
  mimeTypes?: readonly MimeType[]
  /** Allowed file extensions, e.g. ['.png', '.jpg']. */
  extensions?: readonly string[]
  /** Maximum file size in bytes; `limits.fileSize` still applies. */
  maxSize?: number
  /** Whether a file must be sent in this field. Defaults to false. */
  required?: boolean
  /** Whether this field accepts more than one file. Defaults to false. */
  multiple?: boolean
}

/** A route's full multipart schema: field name -> criteria. With at least one field, files in any other are refused. */
export type MultipartFields = Record<string, MultipartFieldCriteria>

/**
 * Limits enforced by busboy while parsing a multipart request.
 */
export interface MultipartLimits {
  /**
   * Maximum size of the whole body in bytes (default: 50MB; `Infinity` turns it off).
   * Independent of the app's `maxBodyBytes`, which does not apply to multipart bodies.
   */
  bodyBytes?: number
  /** Maximum field name size in bytes (default: 100) */
  fieldNameSize?: number
  /** Maximum field value size in bytes (default: 1MB) */
  fieldSize?: number
  /** Maximum number of non-file fields (default: 1000) */
  fields?: number
  /** Maximum file size in bytes (default: 10MB) */
  fileSize?: number
  /** Maximum number of files (default: 10) */
  files?: number
  /** Maximum number of parts, fields + files (default: 1000) */
  parts?: number
}

/**
 * Controls where uploaded file contents are stored while being parsed.
 */
export interface MultipartFileHandling {
  /** Keep file contents in memory as a Buffer (default: true) */
  keepInMemory?: boolean
  /** Directory used to store files on disk when `keepInMemory` is false (default: os.tmpdir()) */
  tempDir?: string
}

/**
 * Validation rules applied to every incoming file, before its stream is consumed.
 */
export interface MultipartValidation {
  /** Allowed MIME types. Empty/undefined means any type is allowed. */
  allowedMimeTypes?: string[]
  /** Allowed file extensions (e.g. ".png"). Empty/undefined means any extension is allowed. */
  allowedExtensions?: string[]
  /** Custom validation function, run after the built-in checks. */
  validator?: (file: MultipartFileInfo) => boolean | Promise<boolean>
}

/** Configuration of the multipart plugin (limits, files and validation). */
export interface MultipartConfig {
  /** Limits applied by busboy during the parse. */
  limits?: MultipartLimits
  /** Where the file content is stored. */
  fileHandling?: MultipartFileHandling
  /** Validation rules applied to each file. */
  validation?: MultipartValidation
}

/** `MultipartConfig` with every default applied (see `resolveConfig`). */
export type ResolvedMultipartConfig = Required<{
  limits: Required<MultipartLimits>
  fileHandling: Required<MultipartFileHandling>
  validation: MultipartValidation
}>

/**
 * Metadata about a file part, known before its contents have been read.
 * This is what validators and the `onFileStart` event receive.
 */
export interface MultipartFileInfo {
  /** Field name in the form */
  fieldName: string
  /** Original filename */
  filename: string
  /** Content-Transfer-Encoding of the part */
  encoding: string
  /** MIME type of the part */
  mimeType: string
}

/** Options of `MultipartFile.save()`. */
export interface SaveOptions {
  /** `false` rejects with `EEXIST` when `path` already exists. Default `true`. */
  overwrite?: boolean
}

/** Options of `request.saveAll()`. */
export interface SaveAllOptions {
  /**
   * Name to save each file under, instead of the name the client sent. Only its
   * base name is used, and a name already taken still gets a random suffix.
   */
  rename?: (file: MultipartFile, index: number) => string | Promise<string>
}

/**
 * A fully processed file: the result of parsing a multipart request.
 */
export interface MultipartFile {
  /** Field name in the form */
  fieldName: string
  /** Original filename */
  filename: string
  /** Content-Transfer-Encoding of the part */
  encoding: string
  /** MIME type of the part */
  mimeType: string
  /** File size in bytes */
  size: number
  /** File extension, including the leading dot (e.g. ".png") */
  extension: string
  /** In-memory contents, set when `keepInMemory` is true */
  buffer?: Buffer
  /** Path to the file on disk, set when `keepInMemory` is false */
  tempPath?: string

  /** Reads the full file contents into memory, regardless of storage mode. */
  toBuffer(): Promise<Buffer>
  /** Copies the file to `path`, creating parent directories as needed. */
  save(path: string, options?: SaveOptions): Promise<void>
  /** Returns a fresh readable stream over the file contents. */
  stream(): NodeJS.ReadableStream
}

/** Result of a multipart parse: fields, files and metadata. */
export interface MultipartResult {
  /** Text fields from the form. Repeated field names become string arrays. */
  fields: Record<string, string | string[]>
  /** Processed files */
  files: MultipartFile[]
  /** Parse metadata. */
  metadata: {
    /** Total processing time in ms */
    processingTime: number
    /** Total bytes read across all files */
    totalSize: number
    /** Number of fields parsed */
    fieldsCount: number
    /** Number of files parsed */
    filesCount: number
  }
}

/**
 * Hooks into the parsing lifecycle, usable both through the plugin config and
 * when driving `MultipartParser` directly.
 */
export interface ParserEvents {
  /** Called for each received text field. */
  onField?: (fieldName: string, value: string) => void
  /** Called when a file starts being received. */
  onFileStart?: (file: MultipartFileInfo) => void
  /** Called for each chunk of a file. */
  onFileData?: (file: MultipartFileInfo, chunk: Buffer) => void
  /** Called when a file finished being processed. */
  onFileEnd?: (file: MultipartFile) => void
  /** Called with the total bytes received so far. */
  onProgress?: (bytesReceived: number) => void
  /** Called when the parse fails. */
  onError?: (error: Error) => void
}

/** Multipart error code (values of `ErrorCodes`). */
export type { ErrorCode } from '../controllers/MultipartError'
