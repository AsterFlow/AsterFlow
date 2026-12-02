/**
 * WebSocket echo control: tells a framework change from machine or load-client drift.
 *
 * Serves the matrix `websocket` app and a bare `Bun.serve` echo, each in its own
 * process, and alternates windows between them with the same client. Every window
 * reports messages/s and the server's CPU time per message. When both servers move
 * together between two sessions, the machine or the client changed, not AsterFlow.
 *
 * Usage: `bun scripts/ws-control.ts [--runs 5] [--duration 3] [--connections 100] [--server-cpus 0-7 --client-cpus 8-15]`
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { adapters } from '../../packages/adapter/src/index.ts'
import { Method } from '../../packages/router/src/index.ts'
import { createMatrixApp } from '../shared/plugin-apps.ts'

/** Servers compared by the script. */
const TARGETS = ['raw', 'asterflow'] as const
type Target = typeof TARGETS[number]

/** One running server. */
interface Subject {
  child: ChildProcess
  port: number
}

/** Outcome of one window. */
interface Sample {
  msgPerSec: number
  /** Server CPU time (user + system) per echoed message, in microseconds. */
  cpuPerMsg: number
}

/**
 * CPU time of this process.
 *
 * @returns User plus system time, in microseconds.
 */
function cpuTime(): number {
  const { user, system } = process.cpuUsage()
  return user + system
}

/**
 * Serves one target on a free port and prints `READY <port>`.
 *
 * @param target - Server to run.
 */
async function serve(target: Target): Promise<void> {
  if (target === 'raw') {
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request, self) {
        if (new URL(request.url).pathname === '/cpu') return Response.json({ cpu: cpuTime() })
        return self.upgrade(request, { data: undefined }) ? undefined : new Response(null, { status: 400 })
      },
      websocket: { message(socket, data) { socket.send(data) } }
    })
    console.log(`READY ${server.port}`)
    return
  }
  const app = createMatrixApp(adapters.bun, 'websocket')
    .controller(new Method({ path: '/cpu' }).type(Method.GET).handler(({ response }) => response.json({ cpu: cpuTime() })))
  await app.listen({ port: 0, hostname: '127.0.0.1' })
  console.log(`READY ${app.driver.server?.port}`)
}

/**
 * Spawns this script as the server of one target.
 *
 * @param target - Server to run.
 * @param cpus - `taskset` CPU list, when pinned.
 * @returns The process and its port.
 */
function start(target: Target, cpus: string | undefined): Promise<Subject> {
  const command = ['bun', fileURLToPath(import.meta.url), '--serve', target]
  const [bin, ...args] = cpus ? ['taskset', '-c', cpus, ...command] : command
  const child = spawn(bin!, args, { stdio: ['ignore', 'pipe', 'inherit'] })
  return new Promise((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`${target} server exited early (code ${code})`)))
    child.stdout.on('data', (chunk: Buffer) => {
      const port = /READY (\d+)/.exec(chunk.toString())?.[1]
      if (port) resolve({ child, port: Number(port) })
    })
  })
}

/**
 * Opens one client socket.
 *
 * @param port - Server port.
 * @returns The open socket; rejects when the upgrade fails.
 */
function connect(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    socket.onopen = () => resolve(socket)
    socket.onerror = () => reject(new Error(`WebSocket upgrade failed on port ${port}`))
  })
}

/**
 * Runs one echo window with one message in flight per socket.
 *
 * @param port - Server port.
 * @param connections - Sockets to open.
 * @param seconds - Window length.
 * @returns Message rate and server CPU per message.
 */
async function measure(port: number, connections: number, seconds: number): Promise<Sample> {
  const serverCpu = async (): Promise<number> => (await (await fetch(`http://127.0.0.1:${port}/cpu`)).json() as { cpu: number }).cpu
  const sockets = await Promise.all(Array.from({ length: connections }, () => connect(port)))
  const payload = JSON.stringify({ text: 'bench' })
  let messages = 0
  let running = true
  const cpuBefore = await serverCpu()
  const started = performance.now()
  for (const socket of sockets) {
    socket.onmessage = () => {
      messages++
      if (running) socket.send(payload)
    }
    socket.send(payload)
  }
  await Bun.sleep(seconds * 1000)
  running = false
  const elapsed = (performance.now() - started) / 1000
  const total = messages
  const cpu = await serverCpu() - cpuBefore
  for (const socket of sockets) socket.close()
  if (total === 0) throw new Error('No message was echoed')
  return { msgPerSec: total / elapsed, cpuPerMsg: cpu / total }
}

/**
 * Middle sample of a list.
 *
 * @param list - Samples.
 * @returns The upper median.
 */
const median = (list: readonly number[]): number => [...list].sort((a, b) => a - b)[list.length >> 1]!

const { values } = parseArgs({
  options: {
    serve: { type: 'string' },
    runs: { type: 'string', default: '5' },
    duration: { type: 'string', default: '3' },
    connections: { type: 'string', default: '100' },
    'server-cpus': { type: 'string' },
    'client-cpus': { type: 'string' }
  }
})

if (values.serve) {
  await serve(values.serve as Target)
} else {
  if (values['client-cpus']) spawnSync('taskset', ['-a', '-p', '-c', values['client-cpus'], String(process.pid)])
  const subjects = new Map<Target, Subject>()
  const samples: Record<Target, Sample[]> = { raw: [], asterflow: [] }
  try {
    for (const target of TARGETS) subjects.set(target, await start(target, values['server-cpus']))
    for (const { port } of subjects.values()) await measure(port, Number(values.connections), 2)
    for (let run = 0; run < Number(values.runs); run++) {
      for (const [target, { port }] of subjects) samples[target].push(await measure(port, Number(values.connections), Number(values.duration)))
    }
  } finally {
    for (const { child } of subjects.values()) {
      child.removeAllListeners('exit')
      child.kill()
    }
  }
  for (const target of TARGETS) {
    const rates = samples[target].map((sample) => sample.msgPerSec)
    const mid = median(rates)
    const spread = ((Math.max(...rates) - Math.min(...rates)) / mid) * 100
    console.log(`${target.padEnd(10)} ${Math.round(mid)} msg/s (±${spread.toFixed(1)}%)  server cpu ${median(samples[target].map((sample) => sample.cpuPerMsg)).toFixed(2)} µs/msg  [${rates.map(Math.round).join(', ')}]`)
  }
}
