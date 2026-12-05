import { afterEach, describe, expect, test } from 'bun:test'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net'
import { AsterFlow, Logger } from '../../../../core/src/index'
import { deadline } from '../../../../plugins/http-proxy/src/controllers/deadline'
import { Method } from '../../../../packages/router/src/index'
import { multipartPlugin } from '../../../../plugins/multipart/src/index'
import { httpProxyPlugin, type HttpProxyConfig, type ProxyTransport } from '../../../../plugins/http-proxy/src/index'
import { on, bunServer } from '../../../helpers/runtime'

class QuietLogger extends Logger {
  protected override write(): void {}
}

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close()
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Upstream that answers with the size of the body, `delay` ms after its end. */
async function upstream(delay = 0): Promise<string> {
  const server = createServer(async (request: IncomingMessage, response) => {
    let size = 0
    try {
      for await (const chunk of request) size += (chunk as Buffer).length
    } catch {
      return // The proxy gave up on the upload.
    }
    await wait(delay)
    response.end(`size ${size}`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => { server.closeAllConnections(); server.close() })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function proxy(config: HttpProxyConfig, maxBodyBytes?: number): Promise<number> {
  const app = on(new AsterFlow({ logger: new QuietLogger(), maxBodyBytes }), 'node').use(httpProxyPlugin, config)
  await app.listen({ port: 0, hostname: '127.0.0.1' })
  cleanup.push(() => app.close({ force: true }))
  return ((app.adapter.server as Server).address() as AddressInfo).port
}

/** Opens a connection, writes the headers and collects the answer. */
function client(port: number, headers: string): { socket: Socket, answer: Promise<string> } {
  const socket = connect(port, '127.0.0.1')
  socket.write(`POST /api/upload HTTP/1.1\r\nHost: app\r\nConnection: close\r\n${headers}\r\n\r\n`)
  const answer = new Promise<string>((resolve) => {
    let text = ''
    socket.on('data', (chunk) => { text += chunk.toString() })
    socket.on('error', () => {})
    socket.on('close', () => resolve(text))
  })
  return { socket, answer }
}

describe('requests without a body', () => {
  /** Upstream that answers and keeps the exact bytes it received. */
  async function recorder(): Promise<{ url: string, requests: string[] }> {
    const requests: string[] = []
    const server = createTcpServer((socket) => {
      let text = ''
      socket.on('error', () => {})
      socket.on('data', async (chunk) => {
        if (text === '') setTimeout(() => { requests.push(text); socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok') }, 30)
        text += chunk.toString()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanup.push(() => { server.close() })
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests }
  }

  test.each(['node', 'bun'] as const)('nothing is invented for them on the %s adapter', async (name) => {
    const { url, requests } = await recorder()
    let port: number
    if (name === 'node') port = await proxy({ routes: { '/api': url } })
    else {
      const app = new AsterFlow({ logger: new QuietLogger() }).use(httpProxyPlugin, { routes: { '/api': url } })
      await app.listen({ port: 0, hostname: '127.0.0.1' })
      cleanup.push(() => app.close({ force: true }))
      port = bunServer(app).port!
    }
    const send = (method: string, headers: string) => new Promise<string>((resolve) => {
      const socket = connect(port, '127.0.0.1', () => socket.write(`${method} /api/d HTTP/1.1\r\nHost: h\r\nConnection: close\r\n${headers}\r\n`))
      let text = ''
      socket.on('data', (chunk) => { text += chunk.toString() })
      socket.on('close', () => resolve(text.slice(9, 12)))
    })
    for (const [method, headers] of [['DELETE', ''], ['OPTIONS', ''], ['POST', ''], ['POST', 'Content-Length: 0\r\n']] as const) {
      expect(await send(method, headers)).toBe('200')
      const received = requests.at(-1)!
      expect(received).toStartWith(`${method} /d HTTP/1.1\r\n`)
      expect(received).toEndWith('\r\n\r\n')
      expect(received).not.toMatch(/content-type|transfer-encoding|content-length: [1-9]/i)
    }
  })
})

describe.each(['node', 'fetch'] as ProxyTransport[])('proxied uploads over the %s transport', (transport) => {
  test('a client that uploads for longer than the timeout is not a slow upstream', async () => {
    const port = await proxy({ routes: { '/api': { target: await upstream(), transport, timeout: 150 } } })
    const { socket, answer } = client(port, 'Content-Length: 4')
    for (const byte of 'abcd') {
      await wait(100)
      socket.write(byte)
    }
    expect(await answer).toContain('size 4')
  })

  test('the timeout still applies once the upload is over', async () => {
    const port = await proxy({ routes: { '/api': { target: await upstream(2_000), transport, timeout: 150 } } })
    const { socket, answer } = client(port, 'Content-Length: 2')
    socket.write('ab')
    expect(await answer).toStartWith('HTTP/1.1 504')
  })

  test.each([
    ['declared', 'Content-Length: 12', 'x'.repeat(12)],
    ['chunked', 'Transfer-Encoding: chunked', `c\r\n${'x'.repeat(12)}\r\n0\r\n\r\n`]
  ])('a %s body over maxBodyBytes is a 413, not a bad gateway', async (_label, framing, body) => {
    const port = await proxy({ routes: { '/api': { target: await upstream(), transport } } }, 8)
    const { socket, answer } = client(port, framing)
    socket.write(body)
    const text = await answer
    expect(text).toStartWith('HTTP/1.1 413')
    expect(text).toContain('"code":"PAYLOAD_TOO_LARGE"')
    expect(text).toContain('"limit":8')
  })
})

test.each(['node', 'fetch'] as ProxyTransport[])('maxBodyBytes of a target replaces the app limit, up and down (%s)', async (transport) => {
  const target = await upstream()
  const post = async (port: number, size: number) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/x`, { method: 'POST', body: new Uint8Array(size) })
    await response.arrayBuffer()
    return response.status
  }
  const large = await proxy({ routes: { '/api': { target, transport, maxBodyBytes: Infinity } } }, 8)
  expect(await post(large, 3 * 1024 * 1024)).toBe(200)
  const small = await proxy({ routes: { '/api': { target, transport, maxBodyBytes: 4 } } })
  expect([await post(small, 4), await post(small, 5)]).toEqual([200, 413])
})

test('multipart uploads are forwarded untouched when the multipart plugin is registered first', async () => {
  const target = await upstream()
  const app = on(new AsterFlow({ logger: new QuietLogger() }), 'node')
    .use(multipartPlugin).use(httpProxyPlugin, { routes: { '/api': target } })
    .controller(new Method({ path: '/route', type: ['post'] }).proxy(target).handler(({ response }) => response.success({})))
  await app.listen({ port: 0, hostname: '127.0.0.1' })
  cleanup.push(() => app.close({ force: true }))
  const { port } = (app.adapter.server as Server).address() as AddressInfo
  const body = '--b\r\nContent-Disposition: form-data; name="f"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--b--\r\n'
  for (const path of ['/api/x', '/route']) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=b' }, body })
    expect([path, response.status, await response.text()]).toEqual([path, 200, `size ${body.length}`])
  }
})

describe('deadline', () => {
  test('never fires after stop(), even when the upload goes on', async () => {
    let fired = 0
    const timer = deadline(20, () => { fired++ })
    const chunks = [new Uint8Array(1), new Uint8Array(1)]
    const reader = timer.watch(new ReadableStream({
      pull(controller) {
        const chunk = chunks.shift()
        if (chunk) controller.enqueue(chunk)
        else controller.close()
      }
    }), () => {}).getReader()
    timer.start()
    await reader.read()
    timer.stop()
    await reader.read()
    await wait(50)
    expect(fired).toBe(0)
    timer.start()
    await wait(50)
    expect(fired).toBe(0)
  })

  test('cancels the source, keeps its failure, and with 0 never fires', async () => {
    const timer = deadline(1_000, () => {})
    let reason: unknown
    await timer.watch(new ReadableStream({ cancel: (value) => { reason = value } }), () => {}).cancel('gone')
    expect(reason).toBe('gone')
    let failure: unknown
    await expect(timer.watch(new ReadableStream({ pull: (controller) => controller.error(new Error('cut')) }), (error) => { failure = error }).getReader().read()).rejects.toThrow('cut')
    expect(failure).toMatchObject({ message: 'cut' })
    timer.stop()
    let fired = 0
    deadline(0, () => { fired++ }).start()
    await wait(10)
    expect(fired).toBe(0)
  })
})
