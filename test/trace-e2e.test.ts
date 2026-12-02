import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'

/*
 * End-to-end check of opt-in tracing: `TRACE_ENABLED` is read once at module
 * load, so the app runs in a subprocess started with `ASTERFLOW_TRACE=1`. One
 * request must leave a span for every phase of a body-less GET on the native
 * Bun adapter.
 */

/** Phases recorded by a plain `GET` (no body, so no `parse` span). */
const PHASES = ['match', 'onRequest', 'handler', 'onSend', 'write', 'onFinal'] as const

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
  child = Bun.spawn(['bun', join(import.meta.dir, 'fixtures/trace-app/server.ts')], {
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

test('ASTERFLOW_TRACE=1 records every pipeline span of a request', async () => {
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
