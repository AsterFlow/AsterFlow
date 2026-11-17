import * as busboyNS from 'busboy'
import { randomUUID } from 'crypto'
import { createReadStream, createWriteStream } from 'fs'
import { mkdir, readFile, unlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, extname, join } from 'path'
import { Readable } from 'stream'
import { finished, pipeline } from 'stream/promises'
import {
  MultipartError,
  ErrorCodes,
  resolveConfig,
  type MultipartConfig,
  type MultipartFieldCriteria,
  type MultipartFields,
  type MultipartFile,
  type MultipartFileInfo,
  type MultipartResult,
  type ParserEvents,
  type ResolvedMultipartConfig
} from '../types/multipart'
import { resolveStream } from '../utils/stream'

// `busboy` is a CJS `export =` module (a callable function merged with a
// namespace of types). Depending on the consuming project's `module`/
// `moduleResolution` TS settings, `import * as busboyNS from 'busboy'`
// either resolves directly to that callable, or to a bundler-style
// `{ default: <callable> }` interop wrapper - this normalizes both shapes to
// a single correctly-typed callable, working under either scheme.
type BusboyFactory = (config: busboyNS.BusboyConfig) => busboyNS.Busboy
const busboy = ((busboyNS as unknown as { default?: BusboyFactory }).default
  ?? (busboyNS as unknown as BusboyFactory))

/**
 * The minimal request shape the parser needs. `AsterRequest` satisfies this
 * structurally, so no dependency on `@asterflow/request`'s generics is needed here.
 */
export interface MultipartRequestLike {
  raw: unknown
  getHeaders(): Record<string, string>
}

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

  async save(path: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true })

    if (this.buffer) {
      await writeFile(path, this.buffer)
      return
    }
    if (this.tempPath) {
      await pipeline(createReadStream(this.tempPath), createWriteStream(path))
      return
    }
    throw new Error(`No data available for file "${this.filename}"`)
  }

  stream(): NodeJS.ReadableStream {
    if (this.buffer) return Readable.from(this.buffer)
    if (this.tempPath) return createReadStream(this.tempPath)
    throw new Error(`No data available for file "${this.filename}"`)
  }
}

/** Regra pré-computada de um campo (allow-lists já em `Set` minúsculo). */
interface FieldRule {
  mimeTypes?: ReadonlySet<string>
  extensions?: ReadonlySet<string>
  maxSize?: number
  multiple: boolean
  required: boolean
}

/** Estado de uma chamada de `parse()`. */
interface ParseState {
  settled: boolean
  failed: boolean
  readonly fileCounts: Map<string, number>
  readonly tempPaths: Set<string>
  readonly fail: (error: unknown) => void
  readonly onChunk: (chunk: Buffer) => void
}

const toSet = (values: readonly string[] | undefined): ReadonlySet<string> | undefined =>
  values && values.length > 0 ? new Set(values.map((value) => value.toLowerCase())) : undefined

/**
 * Parser multipart com validação única em streaming: limites globais e regras
 * por campo (`.multipart({ ... })` da rota) são checados uma vez por arquivo,
 * antes de gravar (MIME, extensão, `multiple`) ou enquanto os bytes chegam
 * (`maxSize`). Qualquer falha aborta o parse e apaga os temporários.
 *
 * A instância é sem estado entre chamadas: crie uma por config/rota e reutilize.
 */
export class MultipartParser {
  private readonly config: ResolvedMultipartConfig
  private readonly events: ParserEvents
  private readonly mimeTypes?: ReadonlySet<string>
  private readonly extensions?: ReadonlySet<string>
  private readonly fields = new Map<string, FieldRule>()
  private readonly requiredFields: readonly string[]

  constructor(config: MultipartConfig = {}, events: ParserEvents = {}, fields: MultipartFields = {}) {
    this.config = resolveConfig(config, config.fileHandling?.tempDir ?? tmpdir())
    this.events = events
    this.mimeTypes = toSet(this.config.validation.allowedMimeTypes)
    this.extensions = toSet(this.config.validation.allowedExtensions)

    for (const [name, criteria] of Object.entries(fields)) this.fields.set(name, MultipartParser.compileRule(criteria))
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
    const stream = resolveStream(request.raw)

    if (!stream) {
      this.checkRequired(new Map())
      return {
        fields: {},
        files: [],
        metadata: { processingTime: Date.now() - startedAt, totalSize: 0, fieldsCount: 0, filesCount: 0 }
      }
    }

    return new Promise<MultipartResult>((resolve, reject) => {
      let bytesReceived = 0
      let fieldsCount = 0
      const fields: Record<string, string | string[]> = {}
      const files: MultipartFile[] = []
      const fileTasks: Promise<void>[] = []

      let bb: busboyNS.Busboy
      try {
        bb = busboy({ headers: request.getHeaders(), limits: this.config.limits })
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
          // Não destruímos `stream` (o request): no Node/Express ele divide o
          // socket com a resposta, e destruí-lo vira ECONNRESET no cliente.
          stream.unpipe(bb)
          // Adiado: `fail` pode rodar dentro da pilha de eventos do busboy, e
          // destruí-lo ali é reentrante.
          queueMicrotask(() => bb.destroy())
          // Temporários já finalizados; os em escrita se apagam ao terminar (consumeFile).
          for (const path of state.tempPaths) unlink(path).catch(() => {})
          state.tempPaths.clear()
          reject(err)
        }
      }

      bb.on('field', (name, value, info) => {
        if (state.settled) return

        if (info.valueTruncated) {
          state.fail(new MultipartError(`Field "${name}" exceeds the configured size limit`, ErrorCodes.LIMIT_FIELD_SIZE))
          return
        }

        this.events.onField?.(name, value)

        const existing = fields[name]
        if (existing === undefined) fields[name] = value
        else if (Array.isArray(existing)) existing.push(value)
        else fields[name] = [existing, value]

        fieldsCount++
      })

      bb.on('file', (name, fileStream, info) => {
        if (state.settled) {
          fileStream.resume()
          return
        }

        const task = this.consumeFile(name, fileStream, info, state)
          .then((file) => {
            if (state.settled || !file) return
            files.push(file)
            this.events.onFileEnd?.(file)
          })
          .catch((error) => state.fail(error))

        fileTasks.push(task)
      })

      bb.on('partsLimit', () => state.fail(new MultipartError('Parts limit exceeded', ErrorCodes.LIMIT_PARTS)))
      bb.on('filesLimit', () => state.fail(new MultipartError('Files limit exceeded', ErrorCodes.LIMIT_FILE_COUNT)))
      bb.on('fieldsLimit', () => state.fail(new MultipartError('Fields limit exceeded', ErrorCodes.LIMIT_FIELD_COUNT)))
      bb.on('error', (error) => state.fail(error))
      stream.on('error', (error) => state.fail(error))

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
          fields,
          files,
          metadata: {
            processingTime: Date.now() - startedAt,
            totalSize: bytesReceived,
            fieldsCount,
            filesCount: files.length
          }
        })
      })

      stream.pipe(bb)
    })
  }

  /** Única checagem que só pode rodar no fim: campos obrigatórios ausentes. */
  private checkRequired(fileCounts: ReadonlyMap<string, number>): void {
    for (const field of this.requiredFields) {
      if (!fileCounts.get(field)) {
        throw new MultipartError(`Field "${field}" is required`, ErrorCodes.FIELD_REQUIRED, { field })
      }
    }
  }

  /**
   * Validação síncrona por arquivo, antes de ler o conteúdo: limites globais
   * e regras do campo numa única passada (lookups O(1) em `Set`).
   */
  private checkFile(file: MultipartFileInfo, extension: string, rule: FieldRule | undefined, count: number): MultipartError | undefined {
    const field = file.fieldName
    const mimeType = file.mimeType.toLowerCase()
    const ext = extension.toLowerCase()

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
    info: { filename: string; encoding: string; mimeType: string },
    state: ParseState
  ): Promise<MultipartFile | null> {
    const fileInfo: MultipartFileInfo = {
      fieldName,
      filename: info.filename || 'unknown',
      encoding: info.encoding,
      mimeType: info.mimeType
    }
    const extension = extname(fileInfo.filename)
    const rule = this.fields.get(fieldName)
    const count = (state.fileCounts.get(fieldName) ?? 0) + 1
    state.fileCounts.set(fieldName, count)

    // O busboy pode emitir 'limit' (e 'error' ao truncar) antes de anexarmos o
    // consumidor; os listeners entram antes de qualquer `await`.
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

    // `maxSize` do campo é cortado em streaming, não depois de receber tudo.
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

    await mkdir(this.config.fileHandling.tempDir, { recursive: true })
    const tempPath = join(this.config.fileHandling.tempDir, `multipart-${randomUUID()}${extension}`)

    // `data` e `pipeline()` anexados sem `await` entre eles: senão o stream
    // drena para o contador antes do destino real (arquivos vazios).
    fileStream.on('data', countBytes)
    try {
      await pipeline(fileStream as NodeJS.ReadableStream, createWriteStream(tempPath))
    } catch (error) {
      if (!aborted) state.fail(error)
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
