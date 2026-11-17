import type { OutgoingHttpHeaders, ServerResponse } from 'http'
import type { BaseContext, BodyMap, OutgoingResponse, Responders, ResponseOptions, StreamBody, StreamOptions } from '../types/response'
import type { HttpHeader, Prettify } from '../types/utils'
import { sniffContentType } from '../utils/sniffContentType'
import { CookieSerializer, type CookieOptions } from '../utils/CookieSerializer'
import { HeaderLine } from './HeaderLine'
import { FileBody } from './FileBody'
import { ResponseStream, type ResponseStreamError } from './ResponseStream'

/**
 * Armazenamento tipado por resposta (`response.locals`). Plugins declaram as
 * próprias chaves (opcionais) por augmentation:
 * `declare module '@asterflow/response' { interface ResponseLocals { cookieLines?: Map<string, HeaderLine> } }`.
 */
export interface ResponseLocals {}

/** A `Buffer`/`Uint8Array` body is sent as-is (raw bytes), never JSON-serialized. */
function isBinaryBody(body: unknown): body is Uint8Array {
  return body instanceof Uint8Array
}

/**
 * Marcador global da resposta (`Symbol.for` sobrevive a bundle/minificação
 * e a cópias duplicadas do pacote: `Symbol.for` devolve o mesmo símbolo em
 * qualquer realm do mesmo processo).
 *
 * O core usa-o para saber se um hook de plugin devolveu uma resposta - a
 * checagem por `constructor.name` quebra em builds minificados (o nome da
 * classe é renomeado) e por `instanceof` quebra quando há duas cópias do
 * pacote na árvore de dependências.
 */
export const ASTER_RESPONSE_MARKER = Symbol.for('asterflow.response')

/** `true` quando o valor é uma `AsterResponse` (qualquer cópia do pacote). */
export function isAsterResponse(value: unknown): value is AsterResponse {
  return typeof value === 'object' && value !== null && ASTER_RESPONSE_MARKER in value && value[ASTER_RESPONSE_MARKER] === true
}

// Os casts desta classe são inevitáveis: o builder troca status/contexto só no nível de tipo.
export class AsterResponse<
  RawResponder extends Responders = Responders,
  BodySchema extends BodyMap<RawResponder> = BodyMap<RawResponder>,
  StatusCode extends keyof BodySchema = keyof BodySchema,
  Context extends BaseContext = BaseContext
> {
  /** Marcador de instância - ver `ASTER_RESPONSE_MARKER`. */
  readonly [ASTER_RESPONSE_MARKER] = true

  protected _status: StatusCode
  body?: BodySchema[StatusCode]
  context: Context
  /**
   * `Content-Type` que o próprio `stream()` escolheu (padrão, não pedido pelo
   * usuário). Um `send()` posterior com corpo comum o remove.
   */
  protected streamContentType: string | undefined = undefined
  /** Resposta a um `HEAD` (ver `asHead()`): `serialize()` sai sem corpo. */
  protected headOnly = false
  /**
   * Linhas de cabeçalho repetidas (`appendHeader`/`appendCookie`), emitidas
   * depois de `context.header` e `context.cookies`, sem colapsar: cada
   * `Set-Cookie` sai numa linha própria em todos os adapters (RFC 6265 §4.1).
   * Ficam fora de `context`: uma `AsterResponse` nova não as herda.
   */
  protected headerLines: Array<[string, string]> = []
  /** Armazenamento por resposta, para plugins (ver `ResponseLocals`). Não é herdado por uma resposta nova. */
  readonly locals: ResponseLocals = {}
  /** Linhas de `setCookie(name, value, options)` por `(nome, domínio, path)`. */
  #cookieLines: Map<string, HeaderLine> | undefined = undefined
  #committed = false

  /**
   * `true` depois de `toResponse()`/`toServerResponse()`: os cabeçalhos já
   * foram entregues ao transporte. A partir daí `addHeaderLine()` lança e
   * `HeaderLine.replace()`/`remove()` devolvem `false`.
   */
  get committed(): boolean {
    return this.#committed
  }

  /** Cabeçalhos que não aceitam valor repetido: `appendHeader()` os substitui (RFC 9112 §6.3). */
  static readonly FRAMING_HEADERS: ReadonlySet<string> = new Set(['content-length', 'transfer-encoding', 'host'])

  constructor(options?: ResponseOptions<RawResponder, BodySchema, StatusCode, Context>) {
    this._status = options?.code ?? (200 as StatusCode)
    this.body = options?.data
    this.context = options?.context ?? (({ header: {}, cookies: {} }) as Context)
  }
  
  status<NS extends keyof BodySchema>(code: NS) {
    this._status = code as unknown as StatusCode
    return this as unknown as AsterResponse<RawResponder, BodySchema, NS, Context>
  }
  code<NS extends keyof BodySchema>(code: NS) { return this.status(code) }
  getStatus() { return this._status }

  /**
   * Marca a resposta como resposta a um `HEAD` (RFC 9110 §9.3.2): os
   * cabeçalhos (e o `Content-Length` que o `GET` teria) seguem, mas
   * `serialize()`/`getOutgoing()` devolvem corpo `null` em qualquer transporte
   * (um corpo em streaming é liberado sem ser lido). O adapter chama isto
   * depois dos hooks `onSend`, então plugins ainda veem o corpo original.
   */
  asHead(): this {
    this.headOnly = true
    return this
  }

  /** `true` depois de `asHead()`. */
  isHead(): boolean {
    return this.headOnly
  }

  /**
   * Define o corpo. Quando um corpo anterior é trocado por outro, o
   * `Content-Length` antigo é removido (ele descrevia o corpo anterior) e,
   * se o anterior veio de `stream()` com `Content-Type` padrão e o novo não é
   * um stream, esse `Content-Type` também sai.
   */
  send(data: BodySchema[StatusCode]) {
    if (this.body !== undefined && this.body !== data) {
      this.dropBodyHeaders(data)
      // Um FileBody substituído nunca será enviado: a resposta é dona do fd e o libera.
      if (this.body instanceof FileBody) this.body.destroy()
    }
    this.body = data
    return this
  }
  json(data: BodySchema[StatusCode]) {
    type NewContext = Prettify<{
      header: Prettify<Context['header'] & { 'Content-Type': 'application/json' }>
      cookies: Context['cookies']
    }>

    this.send(data)
    this.context = {
      ...this.context,
      header: {
        ...this.context.header,
        'Content-Type': 'application/json'
      }
    }

    return this as unknown as AsterResponse<RawResponder, BodySchema, StatusCode, NewContext>
  }

  /**
   * Sends a raw `Buffer`/`Uint8Array` body (e.g. a file read from disk).
   * Unlike `send`/`json`, the body is written to the response exactly as
   * given - never `JSON.stringify`'d or `String()`'d - so the client
   * receives just the file's bytes, no wrapping object.
   *
   * `contentType` is optional: pass it when you already know the MIME type
   * (cheapest - skips detection entirely). Omitted, it's detected straight
   * from `data`'s leading magic bytes via `sniffContentType` - O(1)
   * relative to the payload size, it inspects at most ~12 bytes and never
   * scans the buffer. Falls back to `application/octet-stream` only if
   * nothing matches.
   */
  file(data: Uint8Array, contentType?: string): AsterResponse<RawResponder, BodySchema, StatusCode, Prettify<{
    header: Prettify<Context['header'] & { 'Content-Type': string }>
    cookies: Context['cookies']
  }>>
  /**
   * Envia um `FileBody` (fd já aberto, com faixa): equivale a
   * `stream(body, { length: body.size, contentType })`. A resposta passa a ser
   * dona do fd: ele é liberado no fim do envio, no abort do cliente, em `HEAD`
   * /204/304 e também se o corpo for trocado por outro `send()` antes do envio.
   * `contentType` omitido: `application/octet-stream` (ou o já definido).
   */
  file(body: FileBody, contentType?: string): AsterResponse<RawResponder, BodySchema, StatusCode, Prettify<{
    header: Prettify<Context['header'] & { 'Content-Type': string }>
    cookies: Context['cookies']
  }>>
  file(data: Uint8Array | FileBody, contentType?: string) {
    type NewContext = Prettify<{
      header: Prettify<Context['header'] & { 'Content-Type': string }>
      cookies: Context['cookies']
    }>

    if (data instanceof FileBody) return this.stream(data, { length: data.size, contentType })
    this.send(data as unknown as BodySchema[StatusCode])
    this.context = {
      ...this.context,
      header: {
        ...this.context.header,
        'Content-Type': contentType ?? sniffContentType(data) ?? 'application/octet-stream'
      }
    }

    return this as unknown as AsterResponse<RawResponder, BodySchema, StatusCode, NewContext>
  }

  success(data: BodySchema[200]) { return this.status(200).send(data) }
  created(data: BodySchema[201]) { return this.status(201).send(data) }
  noContent(data: BodySchema[204]) { return this.status(204).send(data) }
  /** 304 sem corpo (cache condicional: `ETag`/`If-None-Match`). Os cabeçalhos definidos seguem. */
  notModified() { return this.status(304).send(null as BodySchema[304]) }
  /** 413: corpo maior que o limite (`maxBodyBytes`). */
  payloadTooLarge(data: BodySchema[413]) { return this.status(413).send(data) }
  badRequest(data: BodySchema[400]) { return this.status(400).send(data) }
  unauthorized(data: BodySchema[401]) { return this.status(401).send(data) }
  forbidden(data: BodySchema[403]) { return this.status(403).send(data) }
  notFound(data: BodySchema[404]) { return this.status(404).send(data) }
  tooManyRequests(data: BodySchema[429]) { return this.status(429).send(data) }
  validationError(data: BodySchema[422]) { return this.status(422).send(data) }
  internalServerError(data: BodySchema[500]) { return this.status(500).send(data) }
  serviceUnavailable(data: BodySchema[503]) { return this.status(503).send(data) }

  setHeader<Name extends HttpHeader, Value extends string>(
    name: Name,
    value: Value
  ) {
    type NewContext = Prettify<{
      header: Prettify<Context['header'] & Record<Name, Value>>
      cookies: Context['cookies']
    }>

    this.context = {
      ...this.context,
      header: {
        ...this.context.header,
        [name]: value
      }
    }

    return this as unknown as AsterResponse<RawResponder, BodySchema, StatusCode, NewContext>
  }

  /**
   * Sem `options`: grava em `context.cookies` (linha `nome=valor`, sem
   * atributos), como sempre.
   *
   * Com `options`: serializa e valida a linha (`CookieSerializer`: nome
   * token, valor `cookie-octet`, `Max-Age` inteiro, `SameSite=None` e
   * `Partitioned` exigem `Secure`, regras de `__Secure-`/`__Host-`; lança
   * `CookieError`) e a guarda como linha `Set-Cookie` indexada por
   * `(nome, domínio, path)`: repetir a mesma chave substitui a linha
   * anterior; outro `path`/`domain` gera outra linha. Também remove `name`
   * de `context.cookies` (a forma sem `options`): a linha com atributos vence,
   * sem um segundo `Set-Cookie` para o mesmo nome. O retorno é `this` (o tipo
   * de `context.cookies` não muda, porque o valor não fica lá).
   *
   * Precedência entre as formas: 3 argumentos depois de 2 remove a entrada de
   * `context.cookies` (a linha com atributos vence). 2 argumentos depois de 3
   * **não** remove a linha com atributos (comportamento de sempre): saem duas
   * linhas `Set-Cookie`, e o navegador fica com a última. Para que a forma de 2
   * argumentos substitua a linha de mesmo nome sem `domain`/`path`, use
   * `replaceCookie(name, value)`.
   */
  setCookie<Name extends string, Value extends string>(name: Name, value: Value): AsterResponse<RawResponder, BodySchema, StatusCode, Prettify<{
    header: Context['header']
    cookies: Prettify<Context['cookies'] & Record<Name, Value>>
  }>>
  setCookie(name: string, value: string, options: CookieOptions): this
  setCookie<Name extends string, Value extends string>(
    name: Name,
    value: Value,
    options?: CookieOptions
  ): unknown {
    if (options !== undefined) {
      const line = CookieSerializer.serialize(name, value, options)
      const key = CookieSerializer.key(name, options)
      if (Object.hasOwn(this.context.cookies, name)) {
        const cookies = { ...this.context.cookies }
        delete cookies[name]
        this.context = { ...this.context, cookies }
      }
      this.#cookieLines ??= new Map()
      const previous = this.#cookieLines.get(key)
      if (previous?.replace(line)) return this
      this.#cookieLines.set(key, this.addHeaderLine('Set-Cookie', line))
      return this
    }
    type NewContext = Prettify<{
      header: Context['header']
      cookies: Prettify<Context['cookies'] & Record<Name, Value>>
    }>

    this.context = {
      ...this.context,
      cookies: {
        ...this.context.cookies,
        [name]: value
      }
    }
    
    return this as unknown as AsterResponse<RawResponder, BodySchema, StatusCode, NewContext>
  }

  /**
   * Como `setCookie(name, value)`, mas antes remove a linha `Set-Cookie` de um
   * `setCookie(name, value, options)` anterior com o mesmo nome **sem**
   * `domain`/`path` (a última chamada vence, sem `Set-Cookie` duplicado).
   * Linhas com `path`/`domain` explícitos continuam (são outros cookies,
   * RFC 6265 §5.3). Opt-in: `setCookie` de 2 argumentos mantém as duas linhas.
   */
  replaceCookie<Name extends string, Value extends string>(name: Name, value: Value): AsterResponse<RawResponder, BodySchema, StatusCode, Prettify<{
    header: Context['header']
    cookies: Prettify<Context['cookies'] & Record<Name, Value>>
  }>> {
    const plainKey = CookieSerializer.key(name)
    const plain = this.#cookieLines?.get(plainKey)
    if (plain) {
      plain.remove()
      this.#cookieLines?.delete(plainKey)
    }
    return this.setCookie(name, value)
  }

  
  /**
   * Corpo em streaming: `ReadableStream`, `AsyncIterable<Uint8Array | string>`
   * (generator async, `Readable` do Node) ou `Blob`/`Bun.file()`. O corpo nunca
   * é bufferizado: `toResponse()` o entrega ao `Response` e `toServerResponse()`
   * faz `pipeline` com backpressure.
   *
   * `Content-Type`: `options.contentType`, senão `blob.type`, senão o
   * `Content-Type` já definido na resposta, senão `application/octet-stream`.
   * `Content-Length`: o anterior é sempre removido; vale `options.length`,
   * senão `blob.size` quando maior que zero.
   */
  stream(source: StreamBody, options: StreamOptions = {}) {
    type NewContext = Prettify<{
      header: Prettify<Context['header'] & { 'Content-Type': string }>
      cookies: Context['cookies']
    }>

    const blob = source instanceof Blob ? source : undefined
    const length = options.length ?? (blob && blob.size > 0 ? blob.size : undefined)
    this.send(source as unknown as BodySchema[StatusCode])

    const existing = this.getHeader('Content-Type')
    const contentType = options.contentType ?? (blob?.type || existing) ?? 'application/octet-stream'
    // Padrão escolhido aqui (não pelo usuário): um `send()` comum depois o descarta.
    const automatic = options.contentType === undefined && (existing === undefined || existing === this.streamContentType)
    this.streamContentType = automatic ? contentType : undefined

    this.removeHeader('Content-Type').removeHeader('Content-Length')
    this.context = {
      ...this.context,
      header: {
        ...this.context.header,
        'Content-Type': contentType,
        ...(length !== undefined ? { 'Content-Length': String(length) } : {})
      }
    }

    return this as unknown as AsterResponse<RawResponder, BodySchema, StatusCode, NewContext>
  }

  /**
   * Troca só o corpo, mantendo status e cabeçalhos (inclusive vários
   * `Set-Cookie` de mixins): o caminho para plugins que reescrevem o corpo no
   * `onSend` (ex.: compressão). O `Content-Length` antigo sai sempre; o novo
   * vem de `options.length`. Um stream segue as regras de `stream()`; um corpo
   * comum mantém o `Content-Type` atual, a não ser que `options.contentType`
   * seja passado.
   */
  replaceBody(body: StreamBody | string | Uint8Array, options: StreamOptions = {}): this {
    if (ResponseStream.isStream(body)) {
      this.stream(body, options)
      return this
    }
    this.body = body as BodySchema[StatusCode]
    this.streamContentType = undefined
    this.removeHeader('Content-Length')
    if (options.contentType !== undefined) this.removeHeader('Content-Type').setHeader('Content-Type', options.contentType)
    if (options.length !== undefined) this.setHeader('Content-Length', String(options.length))
    return this
  }

  /**
   * Acrescenta uma linha de cabeçalho sem substituir as anteriores (como o
   * `response.appendHeader` do Node). Para `Set-Cookie`, cada chamada vira uma
   * linha separada, inclusive com o mesmo nome de cookie e `Path`/`Domain`
   * diferentes. Outros nomes podem ser unidos por vírgula pelo transporte
   * (RFC 9110 §5.3). Não altera `context.header` nem `setCookie()`.
   *
   * Cabeçalhos de enquadramento (`Content-Length`, `Transfer-Encoding`,
   * `Host`) não podem ter valores repetidos (RFC 9112 §6.3): para eles a
   * chamada equivale a `setHeader()` (substitui).
   *
   * Linhas de `appendCookie()` saem **além** das de `setCookie()`/`context.cookies`:
   * usar os dois para o mesmo nome de cookie emite as duas linhas, sem aviso.
   */
  appendHeader(name: HttpHeader, value: string): this {
    if (AsterResponse.FRAMING_HEADERS.has(name.toLowerCase())) {
      this.removeHeader(name).setHeader(name, value)
      return this
    }
    this.headerLines.push([name, value])
    return this
  }

  /**
   * Como `appendHeader()`, mas devolve um `HeaderLine` para trocar
   * (`replace`) ou remover (`remove`) só esta linha depois, sem mexer em
   * `headerLines`. Cabeçalhos de enquadramento (`Content-Length`...) não são
   * aceitos (lança `TypeError`): use `setHeader()`. Nome/valor inválidos
   * (CR/LF...) lançam `TypeError` aqui (`HeaderLine.validate`), não no envio;
   * depois que os cabeçalhos foram enviados (`committed`) também lança.
   */
  addHeaderLine(name: HttpHeader, value: string): HeaderLine {
    if (AsterResponse.FRAMING_HEADERS.has(name.toLowerCase())) throw new TypeError(`${name} cannot be repeated; use setHeader()`)
    HeaderLine.validate(name, value)
    if (this.#committed) throw new TypeError(`Cannot add header ${name}: headers were already sent`)
    const entry: [string, string] = [name, value]
    this.headerLines.push(entry)
    return new HeaderLine({ lines: () => this.headerLines, committed: () => this.#committed }, entry)
  }

  /** Troca o valor de uma linha de `addHeaderLine()`. `false` se ela já saiu. */
  replaceHeaderLine(line: HeaderLine, value: string): boolean {
    return line.replace(value)
  }

  /** Remove uma linha de `addHeaderLine()`. `false` se ela já saiu. */
  removeHeaderLine(line: HeaderLine): boolean {
    return line.remove()
  }

  /** Atalho para `appendHeader('Set-Cookie', line)`: `line` é a linha completa (`sid=a; Path=/a`). */
  appendCookie(line: string): this {
    return this.appendHeader('Set-Cookie', line)
  }

  /** Valores acrescentados com `appendHeader()` para `name` (sem diferenciar caixa), na ordem. */
  getHeaderLines(name: string): string[] {
    const lower = name.toLowerCase()
    return this.headerLines.filter(([key]) => key.toLowerCase() === lower).map(([, value]) => value)
  }

  /** Valor de um cabeçalho de `context.header`, sem diferenciar caixa. */
  getHeader(name: string): string | undefined {
    const key = this.findHeaderKeys(name)[0]
    return key === undefined ? undefined : this.context.header[key]
  }

  /**
   * Remove um cabeçalho de `context.header` (todas as grafias de caixa) e as
   * linhas de `appendHeader()` com o mesmo nome. `context.cookies` fica.
   */
  removeHeader(name: string): this {
    const lower = name.toLowerCase()
    if (this.headerLines.some(([key]) => key.toLowerCase() === lower)) {
      this.headerLines = this.headerLines.filter(([key]) => key.toLowerCase() !== lower)
    }
    const keys = this.findHeaderKeys(name)
    if (keys.length === 0) return this
    const header = { ...this.context.header }
    for (const key of keys) delete header[key]
    this.context = { ...this.context, header }
    return this
  }

  /**
   * Status, cabeçalhos e corpo finais antes do envio, com os mixins de
   * `serialize()` aplicados (CORS, cookies...). Um corpo em streaming sai
   * intacto (a mesma instância), para plugins que o reescrevem (compressão).
   */
  getOutgoing(): OutgoingResponse {
    return this.serialize()
  }

  /** Cabeçalhos e corpo prontos para o transporte (Web `Response` ou `ServerResponse`). */
  protected serialize(): OutgoingResponse {
    const outgoing = this.serializeBody()
    if (!this.headOnly || outgoing.body === null) return outgoing
    const { status, headers, body } = outgoing
    if (ResponseStream.isStream(body)) {
      void ResponseStream.discard(body)
    } else if (!ResponseStream.isNullBodyStatus(status) && !headers.has('Content-Length') && !headers.has('Content-Encoding')) {
      // Com `Content-Encoding` (ex.: compressão) o tamanho codificado é desconhecido: fica sem.
      headers.set('Content-Length', String(typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength))
    }
    return { status, headers, body: null }
  }

  /** `serialize()` sem o tratamento de `HEAD`. */
  private serializeBody(): OutgoingResponse {
    const headers = new Headers({ 'Content-Type': 'text/plain' })
    for (const [k, v] of Object.entries(this.context.header)) headers.set(k, v)
    for (const [n, v] of Object.entries(this.context.cookies)) headers.append('Set-Cookie', `${n}=${v}`)
    for (const [n, v] of this.headerLines) headers.append(n, v)

    const status = Number(this._status)
    // 101/103/204/205/304 não têm corpo: sem `Content-Type` padrão (um definido pelo usuário segue).
    if (ResponseStream.isNullBodyStatus(status)) {
      if (this.getHeader('Content-Type') === undefined) headers.delete('Content-Type')
      return { status, headers, body: ResponseStream.isStream(this.body) ? this.body : null }
    }
    if (isBinaryBody(this.body)) {
      if (this.getHeader('Content-Type') === undefined) headers.set('Content-Type', 'application/octet-stream')
      return { status, headers, body: this.body }
    }

    if (ResponseStream.isStream(this.body)) {
      if (this.getHeader('Content-Type') === undefined) headers.set('Content-Type', 'application/octet-stream')
      return { status, headers, body: this.body }
    }

    if (typeof this.body === 'object') headers.set('Content-Type', 'application/json')
    const body = headers.get('Content-Type') === 'application/json' ? JSON.stringify(this.body) : String(this.body)
    return { status, headers, body }
  }

  /**
   * `Response` da Fetch API (adapters Bun e Fastify). `options.method`: com
   * `HEAD`, um corpo em streaming é liberado sem ser lido e sai sem corpo.
   * `options.onStreamError`: recebe a falha de uma fonte `AsyncIterable` no meio
   * do envio (o corpo sai truncado/abortado; não há como responder 500).
   * `options.silentStreamAbort`: aborta esse envio sem motivo (o Bun.serve
   * imprimiria o stack de novo); use só junto de `onStreamError`.
   */
  toResponse(options: { method?: string, onStreamError?: (err: ResponseStreamError) => void, silentStreamAbort?: boolean } = {}): globalThis.Response {
    const { status, headers, body } = this.serialize()
    this.#committed = true
    if (!ResponseStream.isStream(body)) {
      // HEAD explícito (não depende do runtime descartar): sem corpo, com o
      // `Content-Length` que o GET teria (RFC 9110 §9.3.2).
      if (body !== null && options.method?.toUpperCase() === 'HEAD') {
        // Com `Content-Encoding` (ex.: compressão) o tamanho codificado é desconhecido: fica sem.
        if (!headers.has('Content-Length') && !headers.has('Content-Encoding')) headers.set('Content-Length', String(typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength))
        return new globalThis.Response(null, { status, headers })
      }
      return new globalThis.Response(body, { status, headers })
    }

    if (ResponseStream.isNullBodyStatus(status) || options.method?.toUpperCase() === 'HEAD') {
      void ResponseStream.discard(body)
      return new globalThis.Response(null, { status, headers })
    }
    return new globalThis.Response(ResponseStream.toWeb(body, options.onStreamError, { silentAbort: options.silentStreamAbort }), { status, headers })
  }

  /**
   * Escreve no `ServerResponse` do Node. Corpos comuns: síncrono, como sempre.
   * Corpo em streaming: devolve uma `Promise` que resolve no fim do envio e
   * rejeita com `ResponseStreamError` se a fonte falhar ou o cliente abortar.
   *
   * Uma fonte que ainda abre (ex.: `fs.createReadStream` antes do `'open'`,
   * ou um `Bun.file()`) é aguardada antes dos cabeçalhos: se falhar (ENOENT),
   * a `Promise` rejeita com o erro original, sem nada enviado, e o adapter
   * responde o 500 padronizado. Outras fontes (generators, `ReadableStream`)
   * não são lidas antes: abra/valide o arquivo antes de chamar `stream()`.
   */
  toServerResponse(output: ServerResponse): void | Promise<void> {
    const { status, headers, body } = this.serialize()
    this.#committed = true
    const writeHead = () => {
      // `fromEntries` manteria só o último Set-Cookie; o Node aceita a lista inteira.
      const outgoing: OutgoingHttpHeaders = Object.fromEntries(headers)
      // Set-Cookie já posto no `ServerResponse` (ex.: `res.cookie()` de um middleware Express) é mantido antes dos nossos.
      const existing = output.getHeader?.('set-cookie')
      const previous = existing === undefined ? [] : Array.isArray(existing) ? existing : [String(existing)]
      const cookies = [...previous, ...headers.getSetCookie()]
      if (cookies.length > 0) outgoing['set-cookie'] = cookies
      output.writeHead(status, outgoing)
    }

    if (!ResponseStream.isStream(body)) {
      // HEAD: o Node descarta o corpo e não calcula o `Content-Length`; ele
      // segue o do GET (RFC 9110 §9.3.2).
      if (body !== null && output.req?.method === 'HEAD' && !headers.has('Content-Length') && !headers.has('Content-Encoding')) {
        headers.set('Content-Length', String(typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength))
      }
      writeHead()
      // HEAD explícito: nada de corpo, mesmo que o `ServerResponse` seja falso/customizado.
      if (output.req?.method === 'HEAD') output.end()
      else output.end(body)
      return
    }
    if (ResponseStream.isNullBodyStatus(status) || output.req?.method === 'HEAD') {
      writeHead()
      output.end()
      return ResponseStream.discard(body)
    }

    const ready = ResponseStream.ready(body)
    if (!ready) {
      writeHead()
      return ResponseStream.pipe(body, output)
    }
    return ready.then(() => {
      writeHead()
      return ResponseStream.pipe(body, output)
    })
  }

  /** Corpo trocado: remove os cabeçalhos que descreviam o corpo anterior. */
  private dropBodyHeaders(next: unknown): void {
    this.removeHeader('Content-Length')
    if (this.streamContentType === undefined || ResponseStream.isStream(next)) return
    if (this.getHeader('Content-Type') === this.streamContentType) this.removeHeader('Content-Type')
    this.streamContentType = undefined
  }

  /** Chaves de `context.header` que casam com `name` sem diferenciar caixa. */
  private findHeaderKeys(name: string): string[] {
    const lower = name.toLowerCase()
    return Object.keys(this.context.header).filter((key) => key.toLowerCase() === lower)
  }

  static create<RawResponder extends Responders>() {
    type BodySchema = BodyMap<RawResponder>
  
    return new AsterResponse<RawResponder, BodySchema, keyof BodySchema, BaseContext>
  }
}