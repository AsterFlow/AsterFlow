import { symlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tempDir } from './temp-dir'

/**
 * Runs a probe script in a separate process, on real Node or on Bun. Under
 * `bun test`, `node:http` and the `ws` package are Bun's own implementations, so
 * behaviour that depends on Node itself is only proved here.
 *
 * The probe prints one JSON document as its last line.
 */
export class NodeProbe {
  static readonly ROOT = join(import.meta.dir, '../..')
  /** `node` in the `PATH`, if any. */
  static readonly node = Bun.which('node')
  /** Packages loaded from `node_modules`: `ws` must be the real one and `url-ast` reads its WASM from disk. */
  static readonly EXTERNAL = ['ws', 'url-ast']

  /**
   * Tells whether the Node probes must be skipped.
   *
   * @returns `true` without `node` in the `PATH` on a developer machine.
   * @throws In CI, where skipping would hide the coverage.
   */
  static get skip(): boolean {
    if (process.env.CI && !NodeProbe.node) throw new Error('node is required for the probes that run on real Node')
    return !NodeProbe.node
  }

  /**
   * Bundles a script for Node.
   *
   * @param script - Path relative to the repository root.
   * @returns Path of the bundle, in a temporary directory that resolves the repository `node_modules`.
   */
  static bundle(script: string): string {
    const dir = tempDir('asterflow-probe-')
    symlinkSync(join(NodeProbe.ROOT, 'node_modules'), join(dir, 'node_modules'))
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    // A separate process: `Bun.build()` inside `bun test` fails to resolve some workspace `package.json` files.
    const external = NodeProbe.EXTERNAL.flatMap((name) => ['--external', name])
    const build = Bun.spawnSync([process.execPath, 'build', join(NodeProbe.ROOT, script), '--target=node', '--format=esm', '--outdir', dir, ...external], { cwd: NodeProbe.ROOT })
    if (build.exitCode !== 0) throw new Error(`bundling ${script} failed: ${build.stderr.toString()}`)
    return join(dir, basename(script).replace(/\.ts$/, '.js'))
  }

  /**
   * Runs a bundle and parses its last output line.
   *
   * @typeParam Result - Shape of the printed JSON.
   * @param runtime - Executable (`node` or `bun`).
   * @param bundle - Path returned by `bundle()`.
   * @param env - Extra environment variables.
   * @returns The parsed JSON.
   * @throws When the process exits with an error (its stderr is in the message).
   */
  static async run<Result>(runtime: string, bundle: string, env: Record<string, string> = {}): Promise<Result> {
    const proc = Bun.spawn([runtime, bundle], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ...env } })
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    if (code !== 0) throw new Error(`${basename(bundle)} exited with ${code}: ${stderr}`)
    return JSON.parse(stdout.trim().split('\n').at(-1)!) as Result
  }
}
