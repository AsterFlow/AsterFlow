import { Method } from '@asterflow/router'

declare const bytes: Uint8Array
declare const stream: ReadableStream<Uint8Array>

export default new Method().type(Method.GET).handler(({ response, url }) =>
  url.getParams() ? response.file(bytes) : response.stream(stream)
)
