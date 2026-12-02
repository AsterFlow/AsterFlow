/**
 * Leak check: live heap of one matrix app on Node after a forced full GC,
 * sampled between load windows.
 *
 * `heapUsed` in the HTTP results is a snapshot taken anywhere in a GC cycle, so
 * it cannot tell garbage from retained memory. Here a leak shows up as a live
 * heap that keeps growing with the number of requests served.
 *
 * Usage: `bun scripts/heap-soak.ts [--apps bare,api-stack] [--windows 5] [--duration 6]`
 * Needs `results/build/server.js` (written by `bun http/run.ts --node-build`).
 */
import autocannon from 'autocannon'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const ENTRY = join(dirname(fileURLToPath(import.meta.url)), '..', 'results', 'build', 'server.js')
/** Preloaded in the server: each SIGUSR2 collects twice and prints the live heap. */
const PRELOAD = 'data:text/javascript,process.on("SIGUSR2",()=>{gc();gc();console.log("HEAP "+process.memoryUsage().heapUsed)})'

const { values } = parseArgs({
  options: {
    apps: { type: 'string', default: 'bare,api-stack,web-stack,csrf,rate-limit,compression,static' },
    windows: { type: 'string', default: '5' },
    duration: { type: 'string', default: '6' }
  }
})

/** Runs the load windows against one app and prints its live heap after each. */
async function soak(app: string): Promise<void> {
  const child = spawn('node', ['--expose-gc', '--import', PRELOAD, ENTRY], {
    env: { ...process.env, BENCH_APP: app },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  /** Value of the next stdout line starting with `prefix`. */
  const next = async (prefix: string): Promise<string> => {
    for (;;) {
      const { value, done } = await lines.next()
      if (done) throw new Error(`${app}: server exited before printing ${prefix}`)
      if (value.startsWith(prefix)) return value.slice(prefix.length).trim()
    }
  }

  try {
    const port = await next('READY')
    const samples: string[] = []
    let served = 0
    for (let i = 0; i < Number(values.windows); i++) {
      const result = await autocannon({
        url: `http://127.0.0.1:${port}/ping`,
        connections: 100,
        duration: Number(values.duration),
        headers: { origin: 'https://a.test', cookie: 'a=1; b=2', 'accept-encoding': 'gzip, br' }
      })
      if (result.non2xx || result.errors) throw new Error(`${app}: ${result.non2xx} non-2xx, ${result.errors} errors`)
      served += result.requests.total
      child.kill('SIGUSR2')
      samples.push((Number(await next('HEAP')) / 1e6).toFixed(2))
    }
    console.log(`${app.padEnd(12)} ${(served / 1e6).toFixed(2)}M requests, live heap MB: ${samples.join(' ')}`)
  } finally {
    child.kill()
  }
}

for (const app of values.apps.split(',')) await soak(app)
