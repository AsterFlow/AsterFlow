import { close, createReadStream, fstat, open, type Stats } from 'node:fs'
import { promisify } from 'node:util'
import path from 'node:path'
import type { AnyAsterRequest } from '@asterflow/request'
import { HttpErrorBody, type AsterResponse, type StreamBody } from '@asterflow/response'
import { DEFAULT_CONFIG, StaticError, type PrecompressedEncoding, type StaticConfig } from '../types/static'
import { MimeTypes } from './MimeTypes'
import { StaticConditional } from './StaticConditional'
import { StaticFile } from './StaticFile'
import { StaticRange } from './StaticRange'

type Served = { path: string, stat: Stats }
type Headers = Record<string, string | undefined>
/** O que o servidor lê do pedido (qualquer `AsterRequest`, de qualquer runtime). */
export type StaticRequest = Pick<AnyAsterRequest, 'getPath' | 'getSearch' | 'getMethod' | 'getHeaders'>
/** Opções de um envio: `fallback` = arquivo do SPA (nunca `immutable`). */
export interface StaticSendOptions { method: string, headers: Headers, fallback?: boolean }

/** Orquestra a resposta de um arquivo estático: resolução, validadores, Range e variantes. */
export class StaticServer {
  static readonly #servers = new WeakMap<object, StaticServer>()
  /** Sufixo do arquivo de cada variante pré-comprimida. */
  static readonly EXTENSION: Readonly<Record<PrecompressedEncoding, string>> = { br: '.br', gzip: '.gz' }
  // Descritores numéricos (não `FileHandle`): o `ReadStream` com `autoClose` é o dono do fd.
  static readonly #openFd = promisify(open)
  static readonly #fstatFd = promisify(fstat)
  static readonly #closeFd = promisify(close)

  readonly config: StaticConfig
  readonly prefix: string
  readonly files: StaticFile
  readonly encodings: PrecompressedEncoding[]

  constructor(config: StaticConfig) {
    if (!config.root) throw new StaticError('@asterflow/static: `root` is required', 'ROOT_REQUIRED')
    // Merge mantido de propósito: `new StaticServer({ root })` direto é API pública (sem passar pelo Plugin.config).
    this.config = { ...DEFAULT_CONFIG, ...config }
    const { maxAge } = this.config
    if (maxAge !== undefined && !(Number.isFinite(maxAge) && maxAge >= 0)) {
      throw new StaticError(`@asterflow/static: \`maxAge\` must be a finite number >= 0 (got ${maxAge})`, 'INVALID_MAX_AGE')
    }
    this.prefix = StaticServer.normalizePrefix(this.config.prefix)
    this.files = new StaticFile(this.config.root, this.config)
    const pre = this.config.precompressed
    this.encodings = pre === true ? ['br', 'gzip'] : pre || []
  }

  /** Um servidor por objeto de config (o contexto do plugin), criado uma vez. */
  static for(config: StaticConfig): StaticServer {
    let server = StaticServer.#servers.get(config)
    if (!server) StaticServer.#servers.set(config, server = new StaticServer(config))
    return server
  }

  /** `/assets/` -> `/assets`; `/` e vazio -> `''`. */
  static normalizePrefix(prefix = '/'): string {
    const trimmed = prefix.replace(/\/+$/, '')
    return trimmed === '' ? '' : trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  }

  /**
   * `Accept-Encoding` (RFC 9110 §12.5.3) lido uma vez: nome -> q. Cabeçalho
   * ausente = mapa vazio (nenhuma variante comprimida é escolhida).
   */
  static parseAcceptEncoding(header: string | undefined): Map<string, number> {
    const accepted = new Map<string, number>()
    if (header === undefined) return accepted
    for (const item of header.split(',')) {
      const [name = '', ...params] = item.trim().toLowerCase().split(';')
      const qParam = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
      const key = name.trim()
      if (!accepted.has(key)) accepted.set(key, qParam === undefined ? 1 : Number(qParam.slice(2)))
    }
    return accepted
  }

  /** O nome exato vence o `*`; `q=0` recusa. */
  static acceptsEncoding(accepted: Map<string, number>, encoding: string): boolean {
    const q = accepted.get(encoding) ?? accepted.get('*')
    return q !== undefined && q > 0
  }

  /**
   * Resposta do arquivo, ou `undefined` para seguir às rotas/404. `routed`:
   * uma rota do app casou com o pedido; então, mesmo com `fallthrough: false`,
   * o plugin não responde 404/405/400/403, nem o redirect 301 de diretório,
   * nem o fallback SPA e deixa a rota responder (um arquivo existente ainda
   * vence a rota de mesmo caminho).
   */
  async handle<R extends AsterResponse>(request: StaticRequest, response: R, routed = false): Promise<R | undefined> {
    // Do alvo cru (não `request.url`, que colapsa `//` e corta em `;`).
    const pathname = request.getPath()
    const query = request.getSearch()
    if (pathname !== this.prefix && !pathname.startsWith(`${this.prefix}/`)) return undefined
    const fallthrough = this.config.fallthrough || routed

    const method = request.getMethod().toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      if (fallthrough) return undefined
      response.status(405).setHeader('Allow', 'GET, HEAD')
        .send(HttpErrorBody.create(405, 'METHOD_NOT_ALLOWED', `Method ${method} is not allowed for static files`))
      return response
    }

    const headers: Headers = request.getHeaders()
    const rel = pathname.slice(this.prefix.length)
    let lookup = await this.files.resolve(rel)
    let fallback = false

    // Rota casada: diretório/dotfile negado não sobrepõem a rota (só um arquivo existente vence).
    if (routed && (lookup.type === 'directory' || lookup.type === 'forbidden')) return undefined
    if (lookup.type === 'directory') {
      // Location a partir dos segmentos normalizados: `//host` nunca vira uma URL protocol-relative.
      const location = `${[this.prefix, ...lookup.segments.map(encodeURIComponent)].join('/')}/`
      response.status(301).setHeader('Location', `${location}${query}`).send(`Redirecting to ${location}`)
      return response
    }
    if (lookup.type === 'forbidden') {
      response.status(403).send(HttpErrorBody.create(403, 'FILE_FORBIDDEN', 'Access to this file is forbidden'))
      return response
    }
    if (lookup.type === 'miss' && !routed && this.isSpaNavigation(lookup.segments, headers)) {
      lookup = await this.files.resolve(`/${this.config.spa}`)
      fallback = true
    }
    if (lookup.type === 'bad') {
      if (fallthrough) return undefined
      response.status(400).send(HttpErrorBody.create(400, 'BAD_PATH', 'Malformed static file path'))
      return response
    }
    const sent = lookup.type === 'file' ? await this.send(lookup, response, { method, headers, fallback }) : undefined
    if (sent || fallthrough) return sent
    response.status(404).send(HttpErrorBody.create(404, 'FILE_NOT_FOUND', `Unable to find file: ${pathname}`))
    return response
  }

  /** SPA: pede HTML, último segmento sem extensão e nenhum segmento dotfile. */
  protected isSpaNavigation(segments: string[], headers: Headers): boolean {
    if (!this.config.spa || !(headers.accept ?? '').includes('text/html')) return false
    return !segments.some((part) => part.startsWith('.')) && path.extname(segments.at(-1) ?? '') === ''
  }

  /** Variante pré-comprimida aceita pelo cliente (ordem de preferência do servidor). */
  protected async variant(file: Served, headers: Headers): Promise<{ file: Served, encoding?: PrecompressedEncoding }> {
    if (this.encodings.length === 0) return { file }
    const accepted = StaticServer.parseAcceptEncoding(headers['accept-encoding'])
    for (const encoding of this.encodings) {
      if (!StaticServer.acceptsEncoding(accepted, encoding)) continue
      const found = await this.files.file(file.path + StaticServer.EXTENSION[encoding])
      if (found) return { file: found, encoding }
    }
    return { file }
  }

  /**
   * Abre o arquivo e confere (fstat) que é o mesmo inode verificado na
   * resolução: o descritor aberto é o que vai no corpo, então trocar o
   * symlink/arquivo depois do `realpath` não muda o que é servido.
   * `undefined` se o arquivo sumiu ou foi trocado.
   */
  protected async open(file: Served): Promise<{ fd: number, stat: Stats } | undefined> {
    const fd = await StaticServer.#openFd(file.path, 'r').catch(() => undefined)
    if (fd === undefined) return undefined
    const stat = await StaticServer.#fstatFd(fd).catch(() => undefined)
    if (stat?.isFile() && stat.ino === file.stat.ino && stat.dev === file.stat.dev) return { fd, stat }
    await StaticServer.#closeFd(fd)
    return undefined
  }

  /** Envia `original` (ou uma variante); `undefined` se o arquivo sumiu entre a resolução e a abertura. */
  protected async send<R extends AsterResponse>(original: Served, response: R, { method, headers, fallback = false }: StaticSendOptions): Promise<R | undefined> {
    const { config } = this
    let { file, encoding } = await this.variant(original, headers)
    // GET e HEAD abrem o arquivo antes dos validadores: tamanho, ETag e corpo vêm do mesmo descritor.
    let opened = await this.open(file)
    // Variante sumiu/trocou entre variant() e open(): cai para o arquivo original sem compressão.
    if (!opened && encoding) {
      file = original
      encoding = undefined
      opened = await this.open(original)
    }
    if (!opened) return undefined
    const { stat } = opened
    const strong = config.etag === 'strong'
    const etag = config.etag ? StaticConditional.etag(stat, encoding ? `-${encoding}` : '', strong) : undefined
    const validators = { etag, mtime: config.lastModified ? stat.mtime : undefined }
    const contentType = MimeTypes.withCharset(MimeTypes.lookup(path.extname(original.path), config.mimeTypes))
    const close = async () => { await StaticServer.#closeFd(opened.fd) }

    if (this.encodings.length > 0) {
      const vary = response.getHeader('Vary')
      response.setHeader('Vary', vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding')
    }
    if (etag) response.setHeader('ETag', etag)
    if (config.cacheControl) response.setHeader('Cache-Control', this.cacheControl(fallback))
    // Antes dos 412/304: um 304 leva os mesmos Cache-Control/Expires/Vary/CORS do 200 (RFC 9110 §15.4.5).
    config.setHeaders?.(response, file.path, stat)

    if (StaticConditional.preconditionFailed(headers, validators)) {
      await close()
      response.status(412).send(HttpErrorBody.create(412, 'PRECONDITION_FAILED', 'Precondition failed'))
      return response
    }
    if (StaticConditional.isFresh(headers, validators)) {
      await close()
      // 304 só leva os metadados de cache (§15.4.5): o core serializa corpo nulo sem Content-Type/Length.
      response.notModified()
      return response
    }

    if (encoding) response.setHeader('Content-Encoding', encoding)
    if (config.acceptRanges) response.setHeader('Accept-Ranges', 'bytes')
    if (config.lastModified) response.setHeader('Last-Modified', stat.mtime.toUTCString())

    const range = config.acceptRanges && StaticConditional.ifRangeMatches(headers['if-range'], validators)
      ? StaticRange.parse(headers.range, stat.size)
      : { type: 'none' as const }

    if (range.type === 'unsatisfiable') {
      await close()
      response.status(416).setHeader('Content-Range', StaticRange.contentRange(stat.size))
        .send(HttpErrorBody.create(416, 'RANGE_NOT_SATISFIABLE', 'Requested range not satisfiable'))
      return response
    }
    if (range.type === 'range') {
      response.status(206).setHeader('Content-Range', StaticRange.contentRange(stat.size, range))
      response.stream(await this.body(opened.fd, range.start, range.end, method), { contentType, length: range.end - range.start + 1 })
      return response
    }
    response.status(200).stream(await this.body(opened.fd, 0, stat.size - 1, method), { contentType, length: stat.size })
    return response
  }

  /** `Cache-Control`: o fallback SPA usa `spaCacheControl` (o shell HTML nunca é `immutable`). */
  protected cacheControl(fallback: boolean): string {
    if (fallback) return this.config.spaCacheControl ?? 'no-cache'
    const maxAge = Math.floor(this.config.maxAge ?? 0)
    return `public, max-age=${maxAge}${this.config.immutable && maxAge > 0 ? ', immutable' : ''}`
  }

  /**
   * Corpo `[start, end]` (inclusivo) lido do descritor já aberto (Node e Bun),
   * fechado no fim/abort do stream. Arquivo vazio: `Blob` vazio.
   * Core round 2: o `ResponseStream.ready()` já trata `Bun.file().slice()`,
   * mas o plugin lê pelo fd de propósito: `Bun.file(path)` reabriria o
   * arquivo pelo nome depois da checagem ino/dev de `open()` (TOCTOU de
   * symlink/troca de arquivo), e o caminho por fd é o mesmo em todos os runtimes.
   */
  protected async body(fd: number, start: number, end: number, method = 'GET'): Promise<StreamBody> {
    // HEAD: mesmos cabeçalhos do GET (o `length` é explícito); o core descarta o
    // corpo via `asHead()`, então o fd é fechado já, sem abrir stream.
    if (end < start || method === 'HEAD') {
      await StaticServer.#closeFd(fd)
      return new Blob([])
    }
    return createReadStream('', { fd, start, end, autoClose: true })
  }
}
