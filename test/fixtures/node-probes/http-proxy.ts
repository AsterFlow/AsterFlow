/**
 * Behaviour of the proxy that depends on the HTTP client of the runtime: request
 * framing on pooled sockets, retries, TLS names and `Content-Length` of bodiless
 * responses. Run by test/http-proxy-runtimes.test.ts on Node and on Bun.
 *
 * Env: `PROBE_KEY` and `PROBE_CERT` (PEM files for `localhost`).
 */
import { readFileSync } from 'node:fs'
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type RequestListener, type Server } from 'node:http'
import { createServer as createTlsServer } from 'node:https'
import { connect, createServer as createTcpServer, type AddressInfo, type Server as TcpServer } from 'node:net'
import type { TLSSocket } from 'node:tls'
import { AsterFlow, Logger } from '../../../core/src/index'
import { adapters } from '../../../packages/adapter/src/index'
import { httpProxyPlugin, type HttpProxyConfig } from '../../../plugins/http-proxy/src/index'

class QuietLogger extends Logger {
  protected override write(): void {}
}

/** What an upstream saw of one request. */
interface Seen {
  method: string
  url: string
  headers: IncomingHttpHeaders
  body: string
}

/** Answer read by the probe client. */
interface Answer {
  status: number
  headers: IncomingHttpHeaders
  body: string
}

class HttpProxyProbe {
  readonly #closers: Array<() => unknown> = []

  async run(): Promise<void> {
    const result = {
      smuggling: await this.smuggling(),
      bodiless: await this.bodiless(),
      stale: await this.stale(),
      lengths: await this.lengths(),
      tls: await this.tls()
    }
    for (const close of this.#closers) await close()
    console.log(JSON.stringify(result))
    process.exit(0)
  }

  /** A chunked body that looks like another request, for each method. */
  async smuggling(): Promise<Record<string, { seen: Array<Pick<Seen, 'method' | 'url' | 'body'>>, victim: string }>> {
    const result: Awaited<ReturnType<HttpProxyProbe['smuggling']>> = {}
    for (const method of ['DELETE', 'OPTIONS', 'PROPFIND', 'POST']) {
      const { seen, port } = await this.upstream()
      const proxy = await this.proxy({ routes: { '/api': `http://127.0.0.1:${port}/public` } })
      const body = 'GET /internal/admin HTTP/1.1\r\nHost: internal\r\nX-Ignore: '
      const attack = `${method} /api/x HTTP/1.1\r\nHost: app\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n${body.length.toString(16)}\r\n${body}\r\n0\r\n\r\n`
      await HttpProxyProbe.raw(proxy, attack)
      const victim = await HttpProxyProbe.fetch(proxy, '/api/me', 'GET', { cookie: 'session=victim' })
      result[method] = { seen: seen.map((entry) => ({ method: entry.method, url: entry.url, body: entry.body })), victim: victim.body }
    }
    return result
  }

  /** A `DELETE` without a body keeps having none. */
  async bodiless(): Promise<{ transferEncoding: string | null, body: string }> {
    const { seen, port } = await this.upstream()
    const proxy = await this.proxy({ routes: { '/api': `http://127.0.0.1:${port}` } })
    await HttpProxyProbe.fetch(proxy, '/api/x', 'DELETE')
    return { transferEncoding: seen[0]!.headers['transfer-encoding'] ?? null, body: seen[0]!.body }
  }

  /** The upstream drops a kept-alive connection when its second request arrives. */
  async stale(): Promise<{ get: number[], post: number[], postsReceived: number, fresh: number, freshReceived: number }> {
    const first = await this.resetting(1)
    const second = await this.resetting(1)
    const always = await this.resetting(0)
    const proxy = await this.proxy({ routes: { '/get': first.url, '/post': second.url, '/fresh': always.url } })
    const status = async (path: string, method: string, body?: string) => (await HttpProxyProbe.fetch(proxy, path, method, body === undefined ? {} : { 'content-length': String(body.length) }, body)).status
    const get = [await status('/get/a', 'GET'), await status('/get/b', 'GET')]
    const post = [await status('/post/a', 'POST', 'x'), await status('/post/b', 'POST', 'x')]
    const fresh = await status('/fresh/a', 'GET')
    return { get, post, postsReceived: second.received(), fresh, freshReceived: always.received() }
  }

  /** `Content-Length` of `HEAD` and 304 answers. */
  async lengths(): Promise<{ head: string | null, headEncoded: string | null, notModified: number }> {
    const { port } = await this.upstream((request, response) => {
      if (request.url === '/encoded') response.writeHead(200, { 'content-length': '5', 'content-encoding': 'gzip' })
      else if (request.url === '/304') response.writeHead(304, { etag: '"a"' })
      else response.writeHead(200, { 'content-length': '5', 'content-type': 'text/plain' })
      response.end(request.method === 'HEAD' || request.url === '/304' ? undefined : 'hello')
    })
    const proxy = await this.proxy({ routes: { '/api': `http://127.0.0.1:${port}` } })
    return {
      head: (await HttpProxyProbe.fetch(proxy, '/api/file', 'HEAD')).headers['content-length'] ?? null,
      headEncoded: (await HttpProxyProbe.fetch(proxy, '/api/encoded', 'HEAD')).headers['content-length'] ?? null,
      notModified: (await HttpProxyProbe.fetch(proxy, '/api/304', 'GET')).status
    }
  }

  /** Default options, `https` target, client `Host` that is not in the certificate. */
  async tls(): Promise<{ name: string, host: string, ip: string }> {
    const names: string[] = []
    const server = createTlsServer({ key: readFileSync(process.env.PROBE_KEY!), cert: readFileSync(process.env.PROBE_CERT!) }, (request, response) => {
      names.push(String((request.socket as TLSSocket & { servername?: string }).servername))
      response.end(String(request.headers.host))
    })
    const port = await this.listen(server)
    const proxy = await this.proxy({ routes: { '/name': `https://localhost:${port}`, '/ip': `https://127.0.0.1:${port}` } })
    const answer = await HttpProxyProbe.fetch(proxy, '/name/', 'GET', { host: 'myapp.example' })
    const ip = await HttpProxyProbe.fetch(proxy, '/ip/', 'GET', { host: 'myapp.example' })
    return { name: names[0] ?? `status ${answer.status}`, host: answer.body, ip: ip.body }
  }

  /** Upstream that records every request it parses; answers `page <url>` by default. */
  async upstream(handler: RequestListener = (request, response) => { response.end(`page ${request.url}`) }): Promise<{ seen: Seen[], port: number }> {
    const seen: Seen[] = []
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        seen.push({ method: request.method!, url: request.url!, headers: request.headers, body: Buffer.concat(chunks).toString() })
        handler(request, response)
      })
    })
    return { seen, port: await this.listen(server) }
  }

  /** Upstream that answers `answers` requests per connection and resets on the next one. */
  async resetting(answers: number): Promise<{ url: string, received: () => number }> {
    let received = 0
    const server = createTcpServer((socket) => {
      let served = 0
      socket.on('error', () => {})
      socket.on('data', (chunk) => {
        received += chunk.toString().split(' HTTP/1.1\r\n').length - 1
        if (!chunk.toString().includes(' HTTP/1.1\r\n')) return
        if (served++ < answers) socket.write('HTTP/1.1 200 OK\r\nConnection: keep-alive\r\nContent-Length: 2\r\n\r\nok')
        else socket.resetAndDestroy()
      })
    })
    return { url: `http://127.0.0.1:${await this.listen(server)}`, received: () => received }
  }

  /** App with the proxy plugin; returns its port. */
  async proxy(config: HttpProxyConfig): Promise<number> {
    const app = new AsterFlow({ driver: adapters.node, logger: new QuietLogger() }).use(httpProxyPlugin, config)
    await app.listen({ port: 0, host: '127.0.0.1' })
    this.#closers.push(() => app.close({ force: true }))
    return ((app.driver.server as Server).address() as AddressInfo).port
  }

  listen(server: TcpServer): Promise<number> {
    this.#closers.push(() => { server.close() })
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))
  }

  /** Writes `data` and resolves when the server closes the connection. */
  static raw(port: number, data: string): Promise<string> {
    return new Promise((resolve, reject) => {
      let answer = ''
      const socket = connect(port, '127.0.0.1', () => socket.write(data))
      socket.on('data', (chunk) => { answer += chunk.toString() })
      socket.on('close', () => resolve(answer))
      socket.on('error', reject)
    })
  }

  static fetch(port: number, path: string, method: string, headers: Record<string, string> = {}, body?: string): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const request = httpRequest({ port, host: '127.0.0.1', path, method, headers, agent: false }, (response: IncomingMessage) => {
        let text = ''
        response.on('data', (chunk) => { text += String(chunk) })
        response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body: text }))
      })
      request.on('error', reject)
      request.end(body)
    })
  }
}

await new HttpProxyProbe().run()
