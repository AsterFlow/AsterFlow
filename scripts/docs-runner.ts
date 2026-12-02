// Runs one documentation example: `bun scripts/docs-runner.ts <file>` (see check-docs.ts).
import { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pathToFileURL } from 'node:url'

/** How long servers and background work of an example may still fail after it finished loading. */
const SETTLE_MS = 150

/**
 * Lets the examples use a fixed port: every server listens on a free port of the
 * loopback interface, and `fetch('http://localhost:<port>')` goes to the server that
 * asked for that port.
 */
class ExamplePorts {
  readonly #actual = new Map<string, string>()

  install(): void {
    const actual = this.#actual

    const listen = Server.prototype.listen
    Server.prototype.listen = function (this: Server, ...args: unknown[]) {
      const [target] = args
      const port = typeof target === 'object' && target !== null && 'port' in target ? target.port : target
      const callback = args.findLast((arg) => typeof arg === 'function')
      this.once('listening', () => actual.set(String(port), String((this.address() as AddressInfo).port)))
      return Reflect.apply(listen, this, [{ port: 0, host: '127.0.0.1' }, ...(callback ? [callback] : [])])
    } as typeof listen

    const serve = Bun.serve
    Bun.serve = ((options: Parameters<typeof serve>[0] & { port?: number }) => {
      const server = serve({ ...options, port: 0, hostname: '127.0.0.1' } as Parameters<typeof serve>[0])
      actual.set(String(options.port), String(server.port))
      return server
    }) as typeof serve

    const fetch = globalThis.fetch
    globalThis.fetch = Object.assign((input: string | URL | Request, init?: RequestInit) => {
      if (input instanceof Request) return fetch(input, init)
      const url = new URL(input)
      if (url.hostname === 'localhost') {
        url.hostname = '127.0.0.1'
        url.port = actual.get(url.port) ?? url.port
      }
      return fetch(url, init)
    }, { preconnect: fetch.preconnect })
  }
}

const [file] = process.argv.slice(2)
if (!file) throw new Error('Usage: bun scripts/docs-runner.ts <file>')
new ExamplePorts().install()
// `console.assert` only prints; a wrong claim in an example has to fail the check.
console.assert = (condition, ...message) => {
  if (!condition) throw new Error(`console.assert failed ${message.join(' ')}`.trim())
}
await import(pathToFileURL(file).href)
await Bun.sleep(SETTLE_MS)
process.exit()
