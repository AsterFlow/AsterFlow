import { describe, expect, test } from 'bun:test'
import { rmSync } from 'fs'
import { join } from 'path'

/**
 * Backpressure com o pacote `ws` real no Node. Sob `bun test` o `ws` é o shim
 * do Bun (bufferedAmount não volta a 0 e nem todo callback de escrita roda),
 * então o script plugins/websocket/scripts/node-drain.ts é empacotado para
 * Node e executado com `node`: o cliente pausa o socket TCP, o servidor envia
 * até `send()` devolver `queued`, e o `drain` da rota tem de disparar só
 * depois que o cliente retoma a leitura.
 */
class NodeDrainRunner {
  static readonly ROOT = join(import.meta.dir, '..')
  static readonly SCRIPT = join(NodeDrainRunner.ROOT, 'plugins/websocket/scripts/node-drain.ts')
  // Dentro do repositório para o `node` resolver `ws` e `@asterflow/url-parser` (externos) em node_modules
  static readonly OUT_DIR = join(NodeDrainRunner.ROOT, 'plugins/websocket/.node-drain')

  static async run(node: string): Promise<{ statuses: string[], drains: number[], drainsWhilePaused: number, received: number }> {
    const outdir = join(NodeDrainRunner.OUT_DIR, String(process.pid))
    try {
      const build = await Bun.build({ entrypoints: [NodeDrainRunner.SCRIPT], outdir, target: 'node', format: 'esm', external: ['ws', '@asterflow/url-parser'] })
      if (!build.success) throw new AggregateError(build.logs, 'node-drain build failed')
      const proc = Bun.spawn([node, join(outdir, 'node-drain.js')], { stdout: 'pipe', stderr: 'pipe' })
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
      if (code !== 0) throw new Error(`node-drain exited with ${code}: ${stderr}`)
      return JSON.parse(stdout.trim().split('\n').at(-1)!)
    } finally {
      rmSync(outdir, { recursive: true, force: true })
    }
  }
}

const node = Bun.which('node')
// Em CI a cobertura do drain no Node real é obrigatória: não pular em silêncio
if (process.env.CI && !node) throw new Error('node required for the real-Node drain test')

describe('websocket backpressure on real Node', () => {
  test.skipIf(!node)('a paused client makes send() queue; route.drain fires after it resumes', async () => {
    const result = await NodeDrainRunner.run(node!)
    expect(result.statuses.at(-1)).toBe('queued')
    expect(result.statuses.slice(0, -1).every((status) => status === 'sent')).toBe(true)
    expect(result.drainsWhilePaused).toBe(0)
    expect(result.drains).toEqual([0])
    expect(result.received).toBe(result.statuses.length)
  }, 30_000)
})
