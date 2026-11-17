export interface Responders { [code: number]: unknown }
export type BodyMap<Responder extends Responders> = {
  [S in keyof Responder]: Responder[S]
}

export type BaseContext = {
  header: Record<string, string>
  cookies: Record<string, string>
}

export type ResponseOptions<
  RawResponder extends Responders,
  BodySchema extends BodyMap<RawResponder>,
  StatusCode extends keyof BodySchema,
  Context extends BaseContext
> = {
  data?: BodySchema[StatusCode]
  code?: StatusCode
  context?: Context
}
/**
 * Corpo em streaming aceito por `AsterResponse.stream()`/`send()`.
 *
 * - `ReadableStream` (Web Streams);
 * - `AsyncIterable` de `Uint8Array | string` (generators async e `Readable`
 *   do Node, que é um `AsyncIterable` com `pipe`/`destroy`);
 * - `Blob` (inclui `Bun.file()`).
 */
export type StreamBody = ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | string> | Blob

/** Corpo já pronto para o transporte, como sai do `serialize()`. */
export type OutgoingBody = string | Uint8Array | StreamBody | null

/**
 * Visão da resposta antes do envio (status, cabeçalhos e corpo finais, com os
 * mixins de `serialize()` aplicados). Usada por plugins que reescrevem o corpo
 * (ex.: compressão) a partir de `AsterResponse.getOutgoing()`.
 */
export interface OutgoingResponse {
  status: number
  headers: Headers
  body: OutgoingBody
}

/** Opções de `AsterResponse.stream()`. */
export interface StreamOptions {
  /** `Content-Type`; padrão: `blob.type` ou `application/octet-stream`. */
  contentType?: string
  /** Tamanho em bytes, quando conhecido (vira `Content-Length`); padrão: `blob.size` (> 0). */
  length?: number
}
