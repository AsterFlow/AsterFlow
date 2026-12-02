/**
 * Behaviour of multipart and static that depends on the streams and descriptors of
 * the runtime. Run by test/content-plugins-runtimes.test.ts on Node and on Bun.
 *
 * Env: `PROBE_DIR` (an empty directory).
 */
import { mkdirSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs'
import { connect, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { AsterFlow, Logger } from '../../../core/src/index'
import { adapters } from '../../../packages/adapter/src/index'
import { Plugin } from '../../../packages/plugin/src/index'
import { Method } from '../../../packages/router/src/index'
import { multipartPlugin } from '../../../plugins/multipart/src/index'
import { staticPlugin } from '../../../plugins/static/src/index'

class QuietLogger extends Logger {
  protected override write(): void {}
}

const BOUNDARY = '----probe'
const TYPE = `multipart/form-data; boundary=${BOUNDARY}`

class ContentPluginsProbe {
  readonly #root = join(process.env.PROBE_DIR!, 'public')
  readonly #temp = join(process.env.PROBE_DIR!, 'temp')

  async run(): Promise<void> {
    mkdirSync(this.#root)
    mkdirSync(this.#temp)
    writeFileSync(join(this.#root, 'big.bin'), Buffer.alloc(200_000, 1))
    const app = new AsterFlow({ driver: adapters.node, logger: new QuietLogger() })
      .use(multipartPlugin, { fileHandling: { keepInMemory: false, tempDir: this.#temp }, limits: { bodyBytes: 2_000_000 } })
      .use(staticPlugin, { root: this.#root, prefix: '/files', setHeaders: () => { throw new Error('boom') } })
      .use(staticPlugin, { root: this.#root, prefix: '/hooked' })
      .use(Plugin.create({ name: 'broken' }).on('onSend', ({ request }) => {
        if (request.getPathname().startsWith('/hooked')) throw new Error('boom')
      }))
    app.controller(new Method({ path: '/throw' }).type(Method.POST).handler(() => { throw new Error('boom') }))
    app.controller(new Method({ path: '/echo' }).type(Method.POST).handler(({ request, response }) => response.stream(Readable.from(request.files![0]!.stream()))))
    await app.listen({ port: 0, host: '127.0.0.1' })
    const { port } = app.driver.server!.address() as AddressInfo
    const origin = `http://127.0.0.1:${port}`

    const content = 'x'.repeat(300_000)
    const echo = await this.#upload(`${origin}/echo`, content)
    const result = {
      echo: { status: echo.status, intact: await echo.text() === content },
      afterEcho: await this.#leftovers(),
      thrown: (await this.#upload(`${origin}/throw`, content)).status,
      afterThrow: await this.#leftovers(),
      unknown: (await this.#upload(`${origin}/nope`, content)).status,
      afterUnknown: await this.#leftovers(),
      tooLarge: (await this.#upload(`${origin}/echo`, 'x'.repeat(2_100_000))).status,
      afterTooLarge: await this.#leftovers(),
      afterAbort: await this.#abort(port),
      setHeaders: await this.#statuses(`${origin}/files/big.bin`),
      onSend: await this.#statuses(`${origin}/hooked/big.bin`),
      openFiles: await this.#openFiles()
    }
    await app.close({ force: true })
    console.log(JSON.stringify(result))
    process.exit(0)
  }

  #part(content: string): string {
    return `--${BOUNDARY}\r\nContent-Disposition: form-data; name="doc"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\n${content}`
  }

  #upload(url: string, content: string): Promise<Response> {
    return fetch(url, { method: 'POST', headers: { 'content-type': TYPE }, body: `${this.#part(content)}\r\n--${BOUNDARY}--\r\n` })
  }

  /** Sends half of an upload, disconnects, and reports how many files were there before and after. */
  async #abort(port: number): Promise<{ during: number, after: number }> {
    const socket = connect(port, '127.0.0.1')
    socket.write(`POST /echo HTTP/1.1\r\nHost: x\r\nContent-Type: ${TYPE}\r\nContent-Length: 1900000\r\n\r\n${this.#part('y'.repeat(200_000))}`)
    for (let attempt = 0; attempt < 100 && readdirSync(this.#temp).length === 0; attempt++) await this.#wait()
    const during = readdirSync(this.#temp).length
    socket.destroy()
    return { during, after: await this.#leftovers() }
  }

  async #statuses(url: string): Promise<number[]> {
    const seen = new Set<number>()
    for (let request = 0; request < 10; request++) {
      const response = await fetch(url)
      await response.arrayBuffer()
      seen.add(response.status)
    }
    return [...seen]
  }

  #leftovers(): Promise<number> {
    return this.#settle(() => readdirSync(this.#temp).length)
  }

  /** Descriptors of this process inside the served directory (0 without `/proc`). */
  #openFiles(): Promise<number> {
    return this.#settle(() => {
      try {
        return readdirSync('/proc/self/fd').filter((fd) => {
          try {
            return readlinkSync(`/proc/self/fd/${fd}`).startsWith(this.#root)
          } catch {
            return false
          }
        }).length
      } catch {
        return 0
      }
    })
  }

  /** Waits up to half a second for `count` to reach zero. */
  async #settle(count: () => number): Promise<number> {
    for (let attempt = 0; attempt < 50 && count() > 0; attempt++) await this.#wait()
    return count()
  }

  #wait(): Promise<void> {
    return new Promise((resolve) => { setTimeout(resolve, 10) })
  }
}

await new ContentPluginsProbe().run()
