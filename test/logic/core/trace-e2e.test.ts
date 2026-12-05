import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'

/*
 * End-to-end check of the tracer of `dev/trace`: the app runs in a subprocess
 * started with `ASTERFLOW_TRACE=1`, as `benchmark/http/run.ts --profile` does. One
 * request must leave every span on the native Bun adapter.
 */

/** Spans recorded by a plain `GET`. */
const PHASES = ['match', 'handler', 'onSend', 'send', 'onFinal', 'total'] as const

let child: ReturnType<typeof Bun.spawn<'ignore', 'pipe', 'inherit'>>
let origin = ''

/**
 * Reads the child's stdout until its `READY <origin>` line.
 *
 * @param stream - Child stdout.
 * @returns The origin the app listens on.
 */
async function readyOrigin(stream: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  for await (const chunk of stream) {
    text += decoder.decode(chunk, { stream: true })
    const match = /READY (\S+)/.exec(text)
    if (match) return match[1]!
  }
  throw new Error(`trace app exited before READY: ${text}`)
}

beforeAll(async () => {
  child = Bun.spawn(['bun', join(import.meta.dir, '../../fixtures/trace-app/server.ts')], {
    env: { ...process.env, ASTERFLOW_TRACE: '1' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit'
  })
  origin = await readyOrigin(child.stdout)
})

afterAll(async () => {
  child.kill()
  await child.exited
})

test('a server started with ASTERFLOW_TRACE=1 records every span of a request', async () => {
  const res = await fetch(`${origin}/hello`)
  expect(await res.json()).toEqual({ hello: true })

  // `onFinal` of `/hello` may close after its response reached the client: poll briefly.
  let spans: Record<string, { count: number, mean: number }> = {}
  for (let attempt = 0; attempt < 20 && !PHASES.every((phase) => spans[phase]); attempt++) {
    spans = await (await fetch(`${origin}/__trace`)).json() as typeof spans
  }
  for (const phase of PHASES) {
    expect(spans[phase]?.count).toBeGreaterThanOrEqual(1)
    expect(spans[phase]?.mean).toBeGreaterThanOrEqual(0)
  }
})
