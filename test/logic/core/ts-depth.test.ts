// TS2589 instantiation budget: catches super-linear regressions (e.g. going back to
// per-link MergeProps/Omit in core/src/controllers/Asterflow.ts) before they become TS2589.
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dir, '../../..')
const TSC = join(REPO, 'node_modules', '.bin', 'tsc')

type Mode = 'use' | 'ctl' | 'mixed' | 'split' | 'responses' | 'router' | 'grouped' | 'chained' | 'declared'

function writeFixture (dir: string, mode: Mode, n: number) {
  if (mode === 'responses' || mode === 'chained' || mode === 'declared') return writeResponsesFixture(dir, n, mode)
  if (mode === 'router' || mode === 'grouped') return writeRouterFixture(dir, n, mode === 'grouped')
  const lines = [
    'import { AsterFlow } from \'asterflow\'',
    'import { Plugin } from \'@asterflow/plugin\'',
    'import { Method } from \'@asterflow/router\''
  ]
  const chain: string[] = []
  for (let i = 0; i < n; i++) {
    if (mode !== 'ctl') {
      lines.push(`const p${i} = Plugin.create({ name: 'p${i}' }).extends(() => ({ ext${i}: () => ${i} }))`)
      chain.push(`.use(p${i})`)
    }
    if (mode !== 'use') {
      lines.push(`const r${i} = new Method({ path: '/r${i}', type: 'get' }).handler(({ response }) => response.success({ i: ${i} }))`)
      chain.push(`.controller(r${i})`)
    }
  }
  if (mode === 'split') {
    // Same mixed chain, split into 20-link statements (variant previously in test/types/core/ts-depth-100).
    const size = 20
    for (let s = 0; s * size < chain.length; s++) {
      const head = s === 0 ? 'new AsterFlow()' : `a${s - 1}`
      lines.push(`const a${s} = ${head}\n  ${chain.slice(s * size, (s + 1) * size).join('\n  ')}`)
    }
    lines.push(`export const app = a${Math.ceil(chain.length / size) - 1}`)
  } else lines.push(`export const app = new AsterFlow()\n  ${chain.join('\n  ')}`)
  if (mode !== 'use') {
    lines.push('type Ctx = import(\'asterflow\').InferRoutesContext<typeof app.routes>')
    lines.push('export const first: \'/r0\' = null! as Ctx[\'/r0\'][\'path\']')
    lines.push(`export const last: '/r${n - 1}' = null! as Ctx['/r${n - 1}']['path']`)
  }
  if (mode !== 'ctl') {
    lines.push('export const firstExt: () => 0 = app.ext0')
    lines.push(`export const lastExt: () => ${n - 1} = app.ext${n - 1}`)
  }
  writeFileSync(join(dir, 'fixture.ts'), lines.join('\n') + '\n')
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
    extends: join(REPO, 'tsconfig.json'),
    files: [join(dir, 'fixture.ts')]
  }))
}

/** Routes with a 2-short-circuit middleware + 2 returns, read by `RouteResponses` (WithBody/ResponsePair/MiddlewareResponses). */
/** The same routes in the three forms: `use` in the options, `.use()` in the chain, and everything in the options. */
function writeResponsesFixture (dir: string, n: number, form: 'responses' | 'chained' | 'declared') {
  const lines = [
    'import { AsterFlow, type RouteResponses } from \'asterflow\'',
    'import { Method, Middleware } from \'@asterflow/router\''
  ]
  const chain: string[] = []
  for (let i = 0; i < n; i++) {
    lines.push(`const m${i} = new Middleware({ name: 'm${i}', onRun ({ request, response, next }) {
  if (!request) return response.unauthorized({ e${i}: 'x' })
  if (request.url) return response.forbidden({ f${i}: 1 })
  return next({ u${i}: ${i} })
} })`)
    const handler = `({ response, u${i} }) => u${i} ? response.success([{ id: u${i} }]) : response.notFound({ n${i}: true })`
    const route = {
      responses: `new Method({ path: '/r${i}', type: 'get', use: [m${i}] }).handler(${handler})`,
      chained: `new Method({ path: '/r${i}' }).type('get').use(m${i}).handler(${handler})`,
      declared: `new Method({ path: '/r${i}', type: 'get', use: m${i}, handler: ${handler} })`
    }
    lines.push(`const r${i} = ${route[form]}`)
    lines.push(`export const t${i}: 200 | 401 | 403 | 404 = null! as RouteResponses<typeof r${i}>['status']`)
    chain.push(`.controller(r${i})`)
  }
  lines.push(`export const app = new AsterFlow()\n  ${chain.join('\n  ')}`)
  writeFileSync(join(dir, 'fixture.ts'), lines.join('\n') + '\n')
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: join(REPO, 'tsconfig.json'), files: [join(dir, 'fixture.ts')] }))
}

/** `n` groups with a middleware, a nested group and two verbs on the same path (4 routes each), in a chain or in one `app.group()`. */
function writeRouterFixture (dir: string, n: number, grouped: boolean) {
  const lines = [
    'import { AsterFlow, type InferRoutesContext } from \'asterflow\'',
    'import { Method, Middleware, Router } from \'@asterflow/router\'',
    'const auth = new Middleware({ name: \'auth\', onRun: ({ next }) => next({ user: 1 }) })'
  ]
  const chain: string[] = []
  for (let i = 0; i < n; i++) {
    lines.push(`const list${i} = new Method().handler(({ response }) => response.success({ l${i}: 1 }))`)
    lines.push(`const create${i} = Method.type('post').handler(({ response }) => response.created({ c${i}: 1 }))`)
    lines.push(`const inner${i} = new Router({ path: '/in' }).controller(list${i}, create${i})`)
    lines.push(`const g${i} = new Router({ path: '/g${i}', use: [auth], controllers: [list${i}, create${i}, inner${i}] })`)
    chain.push(grouped ? `g${i}` : `.controller(g${i})`)
  }
  lines.push(`export const app = new AsterFlow()${grouped ? `.group({ basePath: '/', controllers: [${chain.join(', ')}] })` : chain.join('\n  ')}`)
  lines.push('type Ctx = InferRoutesContext<typeof app.routes>')
  lines.push('export const first: readonly [\'get\'] | readonly [\'post\'] = null! as Ctx[\'/g0\'][\'methods\']')
  lines.push(`export const last: '/g${n - 1}/in' = null! as Ctx['/g${n - 1}/in']['path']`)
  writeFileSync(join(dir, 'fixture.ts'), lines.join('\n') + '\n')
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: join(REPO, 'tsconfig.json'), files: [join(dir, 'fixture.ts')] }))
}

function measure (mode: Mode, n: number): number {
  const dir = mkdtempSync(join(tmpdir(), `asterflow-ts-depth-${mode}-${n}-`))
  try {
    writeFixture(dir, mode, n)
    const proc = Bun.spawnSync([TSC, '-p', join(dir, 'tsconfig.json'), '--noEmit', '--extendedDiagnostics'], { cwd: REPO })
    const out = proc.stdout.toString() + proc.stderr.toString()
    const errors = out.split('\n').filter((line) => line.includes('error TS'))
    expect(errors).toEqual([])
    expect(proc.exitCode).toBe(0)
    const match = /^Instantiations:\s+(\d+)/m.exec(out)
    expect(match).not.toBeNull()
    return Number(match![1])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/*
 * Measured on 2026-11-17 (TS 5.8.3): mixed N=1 ~210k, N=25 ~460k, N=50 ~1.18M, N=100 ~4.01M; use N=100 ~350k.
 * Controllers are ~O(n²) (intersection of the route context), so the expected ratio is ~4;
 * the old core already hit TS2589 (5M) at ~8 links.
 */
// Typed responses (2026-11-17, TS 5.8.3): N=25 ~349k, N=50 ~676k (~13k per route with a 2-short-circuit middleware).
const RESPONSES_BUDGET_50 = 900_000
const RESPONSES_MARGINAL = 18_000

describe('TS2589 instantiation budget', () => {
  test('use()+controller() chains grow at most quadratically', () => {
    const base = measure('mixed', 1)
    const n25 = measure('mixed', 25)
    const n50 = measure('mixed', 50)
    const n100 = measure('mixed', 100)
    expect(n50).toBeLessThan(2_000_000)
    // Regression budget (measured ~4.01M; the hard TS2589 limit is 5M per statement).
    expect(n100).toBeLessThan(4_500_000)
    // Marginal cost per use+controller pair between 50 and 100 (currently ~57k).
    expect((n100 - n50) / 50).toBeLessThan(70_000)
    expect((n50 - base) / (n25 - base)).toBeLessThan(4.5)
    // Quadratic gives ~4; cubic would give ~8 between 50 and 100.
    expect((n100 - base) / (n50 - base)).toBeLessThan(5)
  }, 240_000)

  test('controller-only chains stay within budget (routes context)', () => {
    expect(measure('ctl', 50)).toBeLessThan(800_000)
    expect(measure('ctl', 100)).toBeLessThan(2_500_000)
  }, 120_000)

  test('routers keep their routes: linear in one group(), like single controllers in a chain', () => {
    // Measured on 2026-12-04 (TS 5.8.3): chain of 25 routers (100 routes) ~0.95M; group() with 100 ~0.70M.
    expect(measure('router', 25)).toBeLessThan(1_300_000)
    const n50 = measure('grouped', 50)
    const n100 = measure('grouped', 100)
    expect(n100).toBeLessThan(1_000_000)
    expect((n100 - n50) / 50).toBeLessThan(15_000)
  }, 120_000)

  test('100 plugins + 100 controllers split across statements', () => {
    expect(measure('split', 100)).toBeLessThan(5_000_000)
  }, 120_000)

  test.each(['responses', 'chained', 'declared'] as const)('typed responses (WithBody/ResponsePair/MiddlewareResponses) stay linear: %s', (form) => {
    const n25 = measure(form, 25)
    const n50 = measure(form, 50)
    expect(n50).toBeLessThan(RESPONSES_BUDGET_50)
    expect((n50 - n25) / 25).toBeLessThan(RESPONSES_MARGINAL)
  }, 120_000)

  test('100 plugins stay cheap (extensions are linear)', () => {
    const n50 = measure('use', 50)
    const n100 = measure('use', 100)
    expect(n100).toBeLessThan(600_000)
    // Per-link (marginal) cost pins linear growth: currently ~2.5k/link; quadratic would blow up.
    expect((n100 - n50) / 50).toBeLessThan(4_000)
  }, 60_000)
})

/*
 * Consumer of the published packages (publish/*, generated by `bun run build`): ensures the emitted
 * .d.ts keeps WithRoutes/WithExtension and that 50 use()+50 controller() compile outside the monorepo.
 * Skipped when the build does not exist.
 */
const PUBLISH = join(REPO, 'publish')
const hasBuild = ['core', 'plugin', 'router'].every((pkg) => existsSync(join(PUBLISH, pkg, 'dist', 'types', 'index.d.ts')))

describe.skipIf(!hasBuild)('TS2589 with built packages', () => {
  test('emitted Asterflow.d.ts keeps the flat aliases', () => {
    const dts = readFileSync(join(PUBLISH, 'core', 'dist', 'types', 'types', 'asterflowInternal.d.ts'), 'utf8')
    expect(dts).toContain('type WithRoutes<')
    expect(dts).toContain('type WithExtension<')
  })

  test('50 use() + 50 controller() chain from publish/', () => {
    const dir = mkdtempSync(join(tmpdir(), 'asterflow-ts-depth-consumer-'))
    try {
      writeFixture(dir, 'mixed', 50)
      for (const pkg of ['core', 'plugin', 'router']) {
        const name = JSON.parse(readFileSync(join(PUBLISH, pkg, 'package.json'), 'utf8')).name as string
        mkdirSync(join(dir, 'node_modules', name, '..'), { recursive: true })
        symlinkSync(join(PUBLISH, pkg), join(dir, 'node_modules', name), 'dir')
      }
      writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { strict: true, target: 'ESNext', module: 'ESNext', moduleResolution: 'bundler', skipLibCheck: true, noEmit: true, types: [] },
        files: ['fixture.ts']
      }))
      const proc = Bun.spawnSync([TSC, '-p', join(dir, 'tsconfig.json'), '--extendedDiagnostics'], { cwd: dir })
      const out = proc.stdout.toString() + proc.stderr.toString()
      expect(out.split('\n').filter((line) => line.includes('error TS'))).toEqual([])
      expect(proc.exitCode).toBe(0)
      const resolved = Bun.spawnSync([TSC, '-p', join(dir, 'tsconfig.json'), '--traceResolution'], { cwd: dir }).stdout.toString()
      expect(resolved).toContain(join(PUBLISH, 'core', 'dist', 'types', 'index.d.ts'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
