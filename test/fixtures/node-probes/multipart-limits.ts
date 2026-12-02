/**
 * Uploads refused while a file is still being received. The stream of that file fails
 * after the answer was sent; nothing reads it, so only a real process shows that the
 * failure is handled. Run by test/multipart-limits-runtimes.test.ts on Node and on Bun.
 *
 * Prints the statuses of every refused upload and of a request made after them.
 */
import type { AddressInfo } from 'node:net'
import { AsterFlow, Logger } from '../../../core/src/index'
import { adapters } from '../../../packages/adapter/src/index'
import { Method } from '../../../packages/router/src/index'
import { multipartPlugin } from '../../../plugins/multipart/src/index'

class QuietLogger extends Logger {
  protected override write(): void {}
}

const BOUNDARY = '----limits'
const REPEAT = 4
const file = (name: string, size: number) =>
  `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"; filename="${name}.bin"\r\nContent-Type: application/octet-stream\r\n\r\n${'x'.repeat(size)}\r\n`
const field = (name: string, size: number) => `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${'y'.repeat(size)}\r\n`
const many = (count: number, part: string) => part.repeat(count)

/** Bodies over one limit each; every one ends while a file is open or right after a refused one. */
const uploads: Record<string, string> = {
  'files of 10 B': many(11, file('a', 10)),
  'files of 100 KB': many(11, file('a', 100_000)),
  'files of 1 MB': many(11, file('a', 1_000_000)),
  'field size': field('text', 1_200_000) + file('open', 300_000),
  'field count': many(1001, field('n', 1)) + file('open', 300_000),
  'parts': many(1001, field('n', 1)) + file('open', 300_000),
  'file size': file('big', 11_000_000) + file('open', 300_000),
  'body': many(9, file('a', 6_000_000))
}

async function start(name: 'node' | 'bun'): Promise<{ origin: string, close: () => Promise<void> }> {
  const route = new Method({ path: '/upload' }).type(Method.POST).handler(({ request, response }) => response.success({ files: request.files?.length }))
  if (name === 'bun') {
    const app = new AsterFlow({ driver: adapters.bun, logger: new QuietLogger() }).use(multipartPlugin).controller(route)
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    return { origin: `http://127.0.0.1:${app.driver.server!.port}`, close: () => app.close({ force: true }) }
  }
  const app = new AsterFlow({ driver: adapters.node, logger: new QuietLogger() }).use(multipartPlugin).controller(route)
  await app.listen({ port: 0, host: '127.0.0.1' })
  return { origin: `http://127.0.0.1:${(app.driver.server!.address() as AddressInfo).port}`, close: () => app.close({ force: true }) }
}

/** Status of an upload. The client keeps connections alive: one left with unread bytes would hold the next request. */
async function post(origin: string, body: string): Promise<number> {
  const response = await fetch(`${origin}/upload`, { method: 'POST', headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` }, body, signal: AbortSignal.timeout(3_000) })
  await response.text()
  return response.status
}

const result: Record<string, { refused: number[], after: number }> = {}
for (const adapter of 'Bun' in globalThis ? ['node', 'bun'] as const : ['node'] as const) {
  for (const [name, body] of Object.entries(uploads)) {
    const { origin, close } = await start(adapter)
    const refused: number[] = []
    // Without the closing boundary, so that the last file never ends.
    for (let attempt = 0; attempt < REPEAT; attempt++) refused.push(await post(origin, body))
    await new Promise((resolve) => setTimeout(resolve, 20))
    result[`${adapter}: ${name}`] = {
      refused,
      after: await post(origin, `${file('ok', 10)}--${BOUNDARY}--\r\n`)
    }
    await close()
  }
}
console.log(JSON.stringify(result))
process.exit(0)
