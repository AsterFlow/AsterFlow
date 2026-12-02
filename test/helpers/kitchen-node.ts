import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '../..')
const APP = join(ROOT, 'benchmark/apps/kitchen-sink')
/** Inside the repository, so that Node finds the packages left out of the bundle. */
const OUTPUT = join(ROOT, 'test/.node-build', String(process.pid))
const EXTERNAL = ['busboy', 'kfg', 'reminist', 'url-ast', 'ws', 'zod', 'zod/*']

/**
 * The kitchen-sink app in a `node` process, compiled from the current source.
 * The adapters run on Bun's version of `node:http` in every other test.
 */
export class KitchenNodeProcess {
  private constructor(readonly origin: string, private readonly child: Bun.Subprocess) {}

  /**
   * Compiles the app, starts Node and waits until it listens.
   *
   * @param proxyTarget - Upstream of `/proxy`.
   * @throws When `node` is missing, the build fails or the process ends early.
   */
  static async start(proxyTarget: string): Promise<KitchenNodeProcess> {
    const node = Bun.which('node')
    if (!node) throw new Error('The Node adapter must be tested on Node: install it to run the tests.')

    mkdirSync(OUTPUT, { recursive: true })
    const route = join(APP, 'routes/fs/hello.ts')
    // `splitting` keeps one copy of the framework for the server and the route file it loads.
    const build = await Bun.build({ entrypoints: [join(ROOT, 'test/fixtures/kitchen-node/server.ts'), route], root: ROOT, outdir: OUTPUT, target: 'node', format: 'esm', splitting: true, external: EXTERNAL })
    if (!build.success) throw new AggregateError(build.logs, 'kitchen-node build failed')
    const directory = join(OUTPUT, 'benchmark/apps/kitchen-sink')
    cpSync(join(APP, 'public'), join(directory, 'public'), { recursive: true })

    const child = Bun.spawn([node, join(OUTPUT, 'test/fixtures/kitchen-node/server.js')], {
      env: { ...process.env, PROXY_TARGET: proxyTarget, APP_DIRECTORY: directory },
      stdout: 'pipe',
      stderr: 'inherit'
    })
    let output = ''
    for await (const chunk of child.stdout) {
      output += new TextDecoder().decode(chunk)
      const port = /PORT (\d+)\n/.exec(output)?.[1]
      if (port) return new KitchenNodeProcess(`http://127.0.0.1:${port}`, child)
    }
    throw new Error(`The Node process ended with code ${await child.exited} before listening`)
  }

  /** Closes the app gracefully and removes the bundle. @returns The exit code. */
  async stop(): Promise<number> {
    this.child.kill('SIGTERM')
    const code = await this.child.exited
    rmSync(OUTPUT, { recursive: true, force: true })
    return code
  }
}
