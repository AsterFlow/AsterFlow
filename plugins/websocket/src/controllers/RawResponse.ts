import { STATUS_CODES } from 'node:http'
import type { Duplex } from 'node:stream'
import type { AsterResponse } from '@asterflow/response'

/** Headers that describe the connection: the socket is closed after the response. */
const FRAMING = new Set(['connection', 'content-length', 'transfer-encoding'])

/** HTTP/1.1 response on an upgrade socket, which has already left `node:http`. */
export const RawResponse = Object.freeze({
  /**
   * Status line, headers (one line per `Set-Cookie`) and body.
   *
   * @param response - Response to write; a stream body is read to the end.
   */
  async serialize(response: AsterResponse): Promise<Buffer> {
    const native = response.toResponse()
    const body = Buffer.from(await native.arrayBuffer())
    const lines = [`HTTP/1.1 ${native.status} ${STATUS_CODES[native.status] ?? 'Unknown'}`, 'Connection: close', `Content-Length: ${body.length}`]
    native.headers.forEach((value, name) => { if (!FRAMING.has(name)) lines.push(`${name}: ${value}`) })
    return Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1'), body])
  },

  /**
   * Writes the response and closes the socket. A client that already left is ignored.
   *
   * @param socket - Socket of the upgrade.
   * @param response - Response to write.
   */
  async end(socket: Duplex, response: AsterResponse): Promise<void> {
    const raw = await RawResponse.serialize(response)
    if (socket.writable) socket.end(raw, () => socket.destroy())
    else socket.destroy()
  }
})
