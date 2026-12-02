import * as busboyNS from 'busboy'
import { randomUUID } from 'crypto'
import { constants, createReadStream, createWriteStream, openSync } from 'fs'
import { copyFile, mkdir, readFile, unlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, extname, join } from 'path'
import { Readable } from 'stream'
import { finished, pipeline } from 'stream/promises'
import { resolveConfig } from '../utils/config'
import { ErrorCodes, MultipartError } from './MultipartError'
import { MultipartOptions } from './MultipartOptions'
import type {
  MultipartConfig,
  MultipartFieldCriteria,
  MultipartFields,
  MultipartFile,
  MultipartFileInfo,
  MultipartResult,
  ParserEvents,
  ResolvedMultipartConfig,
  SaveOptions
} from '../types/multipart'
import type { BusboyFactory, FieldRule, MultipartRequestLike, ParseState } from '../types/multipartParser'
import { pumpWebBody, resolveBody } from '../utils/stream'

/** Upper bound of the `arrayBuffer()` fast path for Web request bodies (1 MiB). */
const FAST_PATH_MAX = 1024 * 1024
/** Extensions kept in temporary file names; anything else the client sent is dropped. */
const SAFE_EXTENSION = /^\.[a-z0-9]{1,16}$/i

/**
 * `true` when the value is callable as the `busboy` factory.
 *
 * @param value - Candidate export of the `busboy` module.
 */
function isBusboyFactory(value: unknown): value is BusboyFactory {
  return typeof value === 'function'
}

/**
 * Normalizes the `busboy` module across module loaders: busboy ships CommonJS,
 * so the ESM namespace is either `{ default: factory }` or the factory itself,
 * and its declared namespace type matches neither shape. Narrowing from
 * `unknown` avoids any cast.
 *
 * @param namespace - The imported `busboy` namespace.
 * @returns The `busboy` factory.
 * @throws {TypeError} When neither shape holds.
 */
function resolveBusboy(namespace: unknown): BusboyFactory {
  if (typeof namespace === 'object' && namespace !== null && 'default' in namespace && isBusboyFactory(namespace.default)) {
    return namespace.default
  }
  if (isBusboyFactory(namespace)) return namespace
  throw new TypeError('busboy: unsupported module shape (expected a factory function or { default: factory })')
}

/** The `busboy` factory, normalized across module loaders (see `resolveBusboy`). */
const busboy = resolveBusboy(busboyNS)

class ParsedFile implements MultipartFile {
  fieldName: string
  filename: string
  encoding: string
  mimeType: string
  size: number
  extension: string
  buffer?: Buffer
  tempPath?: string

  constructor(data: Omit<MultipartFile, 'toBuffer' | 'save' | 'stream'>) {
    this.fieldName = data.fieldName
    this.filename = data.filename
    this.encoding = data.encoding
    this.mimeType = data.mimeType
    this.size = data.size
    this.extension = data.extension
    this.buffer = data.buffer
    this.tempPath = data.tempPath
  }

  async toBuffer(): Promise<Buffer> {
    if (this.buffer) return this.buffer
    if (this.tempPath) return readFile(this.tempPath)
    throw new Error(`No data available for file "${this.filename}"`)
  }

  async save(path: string, { overwrite = true }: SaveOptions = {}): Promise<void> {
    await mkdir(dirname(path), { recursive: true })

    if (this.buffer) {
      await writeFile(path, this.buffer, { flag: overwrite ? 'w' : 'wx' })
      return
    }
    if (this.tempPath) {
      await copyFile(this.tempPath, path, overwrite ? 0 : constants.COPYFILE_EXCL)
      return
    }
    throw new Error(`No data available for file "${this.filename}"`)
  }

  stream(): NodeJS.ReadableStream {
    if (this.buffer) return Readable.from(this.buffer)
    // Opened now: the file is removed once the response is handed to the transport, which may be before the first read.
    if (this.tempPath) return createReadStream(this.tempPath, { fd: openSync(this.tempPath, 'r') })
    throw new Error(`No data available for file "${this.filename}"`)
  }
}

const toSet = (values: readonly string[] | undefined): ReadonlySet<string> | undefined =>
  values && values.length > 0 ? new Set(values.map((value) => value.toLowerCase())) : undefined

/**
 * Multipart parser with a single streaming validation: global limits and per-field
 * rules (the route `.multipart({ ... })`) are checked once per file,
 * before writing (MIME, extension, `multiple`) or while the bytes arrive
 * (`maxSize`). Any failure aborts the parse and deletes the temporary files.
 *
 * The instance is stateless between calls: create one per config/route and reuse it.
 */
export class MultipartParser {
  private readonly config: ResolvedMultipartConfig
  private readonly events: ParserEvents
  private readonly mimeTypes?: ReadonlySet<string>
  private readonly extensions?: ReadonlySet<string>
  private readonly fields = new Map<string, FieldRule>()
  private readonly requiredFields: readonly string[]
  /** Largest `Content-Length` read in one go for Web bodies: `FAST_PATH_MAX`, capped by `limits.fileSize` and `limits.bodyBytes`. */
  private readonly fastPathLimit: number

  /**
   * @param fields - Rules per field. With at least one, files of any other field are refused; text fields never are.
   * @throws {TypeError} For an unknown option or an invalid value.
   */
  constructor(config: MultipartConfig = {}, events: ParserEvents = {}, fields: MultipartFields = {}) {
    this.config = resolveConfig(config, config.fileHandling?.tempDir ?? tmpdir())
    this.events = events
    this.mimeTypes = toSet(this.config.validation.allowedMimeTypes)
    this.extensions = toSet(this.config.validation.allowedExtensions)

    MultipartOptions.fields(fields)
    for (const [name, criteria] of Object.entries(fields)) this.fields.set(name, MultipartParser.compileRule(criteria))
    this.fastPathLimit = Math.min(FAST_PATH_MAX, this.config.limits.fileSize, this.config.limits.bodyBytes)
    this.requiredFields = [...this.fields].filter(([, rule]) => rule.required).map(([name]) => name)
  }

  private static compileRule(criteria: MultipartFieldCriteria): FieldRule {
    return {
      mimeTypes: toSet(criteria.mimeTypes),
      extensions: toSet(criteria.extensions),
      maxSize: criteria.maxSize,
      multiple: criteria.multiple ?? false,
      required: criteria.required ?? false
    }
  }

  async parse(request: MultipartRequestLike): Promise<MultipartResult> {
    const startedAt = Date.now()
    const source = resolveBody(request.raw)

    if (!source) {
      this.checkRequired(new Map())
      return {
        fields: {},
        files: [],
        metadata: { processingTime: Date.now() - startedAt, totalSize: 0, fieldsCount: 0, filesCount: 0 }
      }
    }

    const headers = request.getHeaders()
    const { bodyBytes, files: maxFiles, ...busboyLimits } = this.config.limits

    return new Promise<MultipartResult>((resolve, reject) => {
      let bytesReceived = 0
      let bodyReceived = 0
      let fieldsCount = 0
      let filesCount = 0
      // A `Map`: field names come from the client and may be `constructor` or `__proto__`.
      const fields = new Map<string, string | string[]>()
      const files: MultipartFile[] = []
      const fileTasks: Promise<void>[] = []

      let bb: busboyNS.Busboy
      try {
        // Browsers and `fetch` write field and file names in UTF-8; busboy would read latin1.
        bb = busboy({ headers, limits: busboyLimits, defParamCharset: 'utf8' })
      } catch (error) {
        reject(new MultipartError(
          error instanceof Error ? error.message : 'Failed to initialize the multipart parser',
          ErrorCodes.PARSE_ERROR
        ))
        return
      }

      const state: ParseState = {
        settled: false,
        failed: false,
        fileCounts: new Map(),
        tempPaths: new Set(),
        onChunk: (chunk) => {
          bytesReceived += chunk.length
          this.events.onProgress?.(bytesReceived)
        },
        fail: (error) => {
          if (state.settled) return
          state.settled = true
          state.failed = true

          const err = error instanceof MultipartError
            ? error
            : new MultipartError(
              error instanceof Error ? error.message : 'Unknown multipart parsing error',
              ErrorCodes.PARSE_ERROR
            )

          this.events.onError?.(err)
          // We do not destroy the request stream: on Node/Express it shares the
          // socket with the response, and destroying it becomes ECONNRESET on the client.
          if (source.kind === 'node') {
            source.stream.off('data', countBody)
            source.stream.unpipe(bb)
            // Nobody reads the rest: left in the socket, it would hold the next request of the connection.
            source.stream.resume()
          }
          // Deferred: `fail` may run inside the busboy event stack, and
          // destroying it there is reentrant.
          queueMicrotask(() => bb.destroy())
          // Temporary files already finished; the ones being written delete themselves when done (consumeFile).
          for (const path of state.tempPaths) unlink(path).catch(() => {})
          state.tempPaths.clear()
          reject(err)
        }
      }

      const countBody = (chunk: Uint8Array | string) => {
        bodyReceived += Buffer.byteLength(chunk)
        if (bodyReceived > bodyBytes) state.fail(MultipartParser.bodyTooLarge(bodyBytes))
      }

      bb.on('field', (name, value, info) => {
        if (state.settled) return

        if (info.valueTruncated) {
          state.fail(new MultipartError(`Field "${name}" exceeds the configured size limit`, ErrorCodes.LIMIT_FIELD_SIZE))
          return
        }

        this.events.onField?.(name, value)

        const existing = fields.get(name)
        if (existing === undefined) fields.set(name, value)
        else if (Array.isArray(existing)) existing.push(value)
        else fields.set(name, [existing, value])

        fieldsCount++
      })

      bb.on('file', (name, fileStream, info) => {
        // Destroying busboy fails the stream of the file being received, also one nobody reads: without a
        // listener that is an uncaught exception. What matters is reported by `consumeFile` and `bb`.
        fileStream.on('error', () => {})

        // Without a file name there is no file: browsers send such a part for an input left empty.
        if (state.settled || !info.filename) {
          fileStream.resume()
          return
        }

        // Counted here, not by busboy, whose limit also counts the parts without a file.
        if (++filesCount > maxFiles) {
          fileStream.resume()
          state.fail(new MultipartError('Files limit exceeded', ErrorCodes.LIMIT_FILE_COUNT))
          return
        }

        // By position in the form: files stored on disk may finish in another order.
        const index = filesCount - 1
        const task = this.consumeFile(name, fileStream, info, state)
          .then((file) => {
            if (state.settled || !file) return
            files[index] = file
            this.events.onFileEnd?.(file)
          })
          .catch((error) => state.fail(error))

        fileTasks.push(task)
      })

      bb.on('partsLimit', () => state.fail(new MultipartError('Parts limit exceeded', ErrorCodes.LIMIT_PARTS)))
      bb.on('fieldsLimit', () => state.fail(new MultipartError('Fields limit exceeded', ErrorCodes.LIMIT_FIELD_COUNT)))
      bb.on('error', (error) => state.fail(error))

      bb.on('close', async () => {
        await Promise.all(fileTasks)
        if (state.settled) return

        try {
          this.checkRequired(state.fileCounts)
        } catch (error) {
          state.fail(error)
          return
        }

        state.settled = true
        resolve({
          fields: Object.fromEntries(fields),
          files,
          metadata: {
            processingTime: Date.now() - startedAt,
            totalSize: bytesReceived,
            fieldsCount,
            filesCount: files.length
          }
        })
      })

      if (Number(headers['content-length']) > bodyBytes) {
        state.fail(MultipartParser.bodyTooLarge(bodyBytes))
        return
      }

      if (source.kind === 'node') {
        source.stream.on('error', (error) => state.fail(error))
        source.stream.on('data', countBody)
        source.stream.pipe(bb)
        return
      }
      pumpWebBody(source, bb, { fastPathLimit: this.fastPathLimit, onChunk: countBody, isStopped: () => state.settled })
        .catch((error) => state.fail(error))
    })
  }

  private static bodyTooLarge(bodyBytes: number): MultipartError {
    return new MultipartError(`Multipart body exceeds the limit of ${bodyBytes} bytes`, ErrorCodes.LIMIT_BODY_SIZE, { limit: bodyBytes })
  }

  /** The only check that can only run at the end: missing required fields. */
  private checkRequired(fileCounts: ReadonlyMap<string, number>): void {
    for (const field of this.requiredFields) {
      if (!fileCounts.get(field)) {
        throw new MultipartError(`Field "${field}" is required`, ErrorCodes.FIELD_REQUIRED, { field })
      }
    }
  }

  /**
   * Synchronous per-file validation, before reading the content: global limits
   * and field rules in a single pass (O(1) `Set` lookups).
   */
  private checkFile(file: MultipartFileInfo, extension: string, rule: FieldRule | undefined, count: number): MultipartError | undefined {
    const field = file.fieldName
    const mimeType = file.mimeType.toLowerCase()
    const ext = extension.toLowerCase()

    if (!rule && this.fields.size > 0) {
      return new MultipartError(`Field "${field}" does not accept files`, ErrorCodes.FIELD_NOT_ALLOWED, { field })
    }
    if (rule && !rule.multiple && count > 1) {
      return new MultipartError(`Field "${field}" accepts only a single file`, ErrorCodes.FIELD_TOO_MANY_FILES, { field, count })
    }
    if ((this.mimeTypes && !this.mimeTypes.has(mimeType)) || (rule?.mimeTypes && !rule.mimeTypes.has(mimeType))) {
      return new MultipartError(`MIME type "${file.mimeType}" is not allowed`, ErrorCodes.INVALID_MIME_TYPE, { field, mimeType: file.mimeType })
    }
    if ((this.extensions && !this.extensions.has(ext)) || (rule?.extensions && !rule.extensions.has(ext))) {
      return new MultipartError(`Extension "${extension}" is not allowed`, ErrorCodes.INVALID_EXTENSION, { field, extension })
    }
    return undefined
  }

  private async runValidator(file: MultipartFileInfo): Promise<MultipartError | undefined> {
    const { validator } = this.config.validation
    if (!validator) return undefined
    try {
      if (await validator(file)) return undefined
      return new MultipartError(`File "${file.filename}" failed custom validation`, ErrorCodes.VALIDATION_FAILED, { field: file.fieldName })
    } catch (error) {
      return new MultipartError(
        `Validator threw an error: ${error instanceof Error ? error.message : 'Unknown error'}`,
        ErrorCodes.VALIDATION_FAILED,
        { field: file.fieldName }
      )
    }
  }

  private async consumeFile(
    fieldName: string,
    fileStream: NodeJS.ReadableStream & { truncated?: boolean },
    info: Omit<MultipartFileInfo, 'fieldName'>,
    state: ParseState
  ): Promise<MultipartFile | null> {
    const { filename, encoding, mimeType } = info
    const fileInfo: MultipartFileInfo = { fieldName, filename, encoding, mimeType }
    const extension = extname(fileInfo.filename)
    const rule = this.fields.get(fieldName)
    const count = (state.fileCounts.get(fieldName) ?? 0) + 1
    state.fileCounts.set(fieldName, count)

    // busboy may emit 'limit' (and 'error' when truncating) before we attach the
    // consumer; the listeners go in before any `await`.
    let aborted = false
    const abort = (error: MultipartError) => {
      aborted = true
      state.fail(error)
    }
    fileStream.once('limit', () => abort(new MultipartError(
      `File "${fileInfo.filename}" exceeds the configured size limit`, ErrorCodes.LIMIT_FILE_SIZE, { field: fieldName }
    )))
    fileStream.on('error', (error) => state.fail(error))

    const invalid = this.checkFile(fileInfo, extension, rule, count) ?? await this.runValidator(fileInfo)
    if (invalid || state.settled) {
      fileStream.resume()
      if (invalid) state.fail(invalid)
      return null
    }

    this.events.onFileStart?.(fileInfo)

    // The field `maxSize` is cut while streaming, not after receiving everything.
    const maxSize = rule?.maxSize
    let size = 0
    const countBytes = (chunk: Buffer) => {
      size += chunk.length
      if (maxSize !== undefined && size > maxSize && !aborted) {
        abort(new MultipartError(
          `Field "${fieldName}" exceeds max size of ${maxSize} bytes`, ErrorCodes.LIMIT_FILE_SIZE, { field: fieldName, maxSize }
        ))
        ;(fileStream as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.()
        return
      }
      state.onChunk(chunk)
      this.events.onFileData?.(fileInfo, chunk)
    }

    if (this.config.fileHandling.keepInMemory) {
      const chunks: Buffer[] = []
      fileStream.on('data', (chunk: Buffer) => {
        countBytes(chunk)
        if (!aborted) chunks.push(chunk)
      })
      try {
        await finished(fileStream)
      } catch (error) {
        if (!aborted) state.fail(error)
        return null
      }
      return aborted ? null : new ParsedFile({ ...fileInfo, size, extension, buffer: Buffer.concat(chunks, size) })
    }

    const { tempDir } = this.config.fileHandling
    try {
      await mkdir(tempDir, { recursive: true })
    } catch (error) {
      fileStream.resume()
      throw MultipartError.storage(error)
    }
    const tempPath = join(tempDir, `multipart-${randomUUID()}${SAFE_EXTENSION.test(extension) ? extension : ''}`)

    // `data` and `pipeline()` attached without an `await` between them: otherwise the stream
    // drains into the counter before the real destination (empty files).
    fileStream.on('data', countBytes)
    const output = createWriteStream(tempPath)
    let diskError: Error | undefined
    output.once('error', (error) => { diskError = error })
    try {
      await pipeline(fileStream as NodeJS.ReadableStream, output)
    } catch (error) {
      if (!aborted) state.fail(diskError === error ? MultipartError.storage(error) : error)
    }

    if (aborted || state.failed) {
      await unlink(tempPath).catch(() => {})
      return null
    }
    state.tempPaths.add(tempPath)
    return new ParsedFile({ ...fileInfo, size, extension, tempPath })
  }
}

export async function parseMultipart(
  request: MultipartRequestLike,
  config?: MultipartConfig,
  events?: ParserEvents,
  fields?: MultipartFields
): Promise<MultipartResult> {
  return new MultipartParser(config, events, fields).parse(request)
}
