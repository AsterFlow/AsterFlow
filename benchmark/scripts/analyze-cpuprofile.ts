/**
 * Summarizes V8/JSC `.cpuprofile` files (written by `--cpu-prof` on Node and
 * Bun): the top self-time functions, filtered to AsterFlow source
 * (`core/`, `packages/`, `plugins/`), with `file:line` and the share of all
 * sampled time.
 *
 * Usage: `bun scripts/analyze-cpuprofile.ts <file.cpuprofile...> [--top 30] [--all] [--json]`
 * `--all` disables the AsterFlow filter; `--json` prints machine-readable output.
 *
 * Frames of bundled JavaScript (e.g. `http/run.ts --node-build`) are mapped back
 * to their TypeScript `file:line` through the bundle's external source map
 * (`<file>.js.map`, Source Map v3), before the AsterFlow filter is applied.
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

/** Call frame of a profile node (Chrome DevTools protocol). */
interface CallFrame {
  functionName: string
  url: string
  /** 0-based line. */
  lineNumber: number
  columnNumber: number
}

/** Node of the profile call tree. */
interface ProfileNode {
  id: number
  callFrame: CallFrame
  hitCount?: number
}

/** `.cpuprofile` document. */
interface CpuProfile {
  nodes: ProfileNode[]
  startTime: number
  endTime: number
  samples?: number[]
  timeDeltas?: number[]
}

/** Aggregated self time of one function. */
export interface HotFunction {
  name: string
  location: string
  selfMs: number
  /** Percent of all sampled time in the profile. */
  selfPct: number
}

/** Repository root, used to print short relative paths. */
const REPO = resolve(fileURLToPath(import.meta.url), '..', '..', '..')
/** Path prefixes that count as AsterFlow source. */
const OWN = /\/(core|packages\/[^/]+|plugins\/[^/]+)\/src\//

/** Base64 digit values of the VLQ alphabet. */
const BASE64 = new Map([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((char, i) => [char, i]))

/**
 * Decodes one comma-separated segment of Base64 VLQ numbers.
 *
 * @param segment - Encoded segment.
 * @returns The signed integers it holds.
 */
function decodeVlq(segment: string): number[] {
  const out: number[] = []
  let value = 0
  let shift = 0
  for (const char of segment) {
    const digit = BASE64.get(char) ?? 0
    value += (digit & 31) << shift
    if (digit & 32) {
      shift += 5
    } else {
      out.push(value & 1 ? -(value >>> 1) : value >>> 1)
      value = 0
      shift = 0
    }
  }
  return out
}

/** Original position of a generated one. */
interface OriginalPosition {
  /** Absolute path of the original source. */
  source: string
  /** 0-based original line. */
  line: number
}

/**
 * Lookup table of one Source Map v3: per generated line, the mapped columns in
 * ascending order with their original source and line.
 */
export class SourceMapIndex {
  readonly #lines: Array<Array<readonly [column: number, source: number, line: number]>> = []
  readonly #sources: string[]

  /**
   * @param map - Parsed source map (`sources`, `sourceRoot`, `mappings`).
   * @param mapPath - Path of the map file; relative sources resolve against its directory.
   */
  constructor(map: { sources: string[], sourceRoot?: string, mappings: string }, mapPath: string) {
    const base = resolve(dirname(mapPath), map.sourceRoot ?? '')
    this.#sources = map.sources.map((source) => resolve(base, source))
    let source = 0
    let line = 0
    for (const encodedLine of map.mappings.split(';')) {
      const segments: Array<readonly [number, number, number]> = []
      let generated = 0
      for (const encoded of encodedLine.split(',')) {
        if (!encoded) continue
        const fields = decodeVlq(encoded)
        generated += fields[0]!
        if (fields.length < 4) continue
        source += fields[1]!
        // fields[3] (original column) is not needed: the report is line-granular.
        line += fields[2]!
        segments.push([generated, source, line])
      }
      this.#lines.push(segments)
    }
  }

  /**
   * Finds the original position of a generated one (the closest mapped column at or before it).
   *
   * @param line - 0-based generated line.
   * @param column - 0-based generated column.
   * @returns The original source and line, or `undefined` when unmapped.
   */
  lookup(line: number, column: number): OriginalPosition | undefined {
    const segments = this.#lines[line]
    if (!segments?.length) return undefined
    let lo = 0
    let hi = segments.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (segments[mid]![0] <= column) lo = mid
      else hi = mid - 1
    }
    const [, source, original] = segments[lo]!
    return { source: this.#sources[source]!, line: original }
  }
}

/** Source maps loaded so far, keyed by generated file (`null` when it has none). */
const SOURCE_MAPS = new Map<string, SourceMapIndex | null>()

/**
 * Maps a frame of a bundled file back to its TypeScript source, when the file
 * has an external `<file>.map` next to it.
 *
 * @param path - Generated file path.
 * @param line - 0-based generated line.
 * @param column - 0-based generated column.
 * @returns The original position, or `undefined` for unbundled or unmapped frames.
 */
export function originalPosition(path: string, line: number, column: number): OriginalPosition | undefined {
  let index = SOURCE_MAPS.get(path)
  if (index === undefined) {
    const mapPath = `${path}.map`
    index = path.endsWith('.js') && existsSync(mapPath) ? new SourceMapIndex(JSON.parse(readFileSync(mapPath, 'utf8')), mapPath) : null
    SOURCE_MAPS.set(path, index)
  }
  return index?.lookup(line, column)
}

/**
 * Computes self time per function, attributing each sample's delta to its leaf node.
 *
 * @param profile - Parsed profile.
 * @param ownOnly - Keep only AsterFlow source frames.
 * @returns Hot functions sorted by self time, descending.
 */
export function hotFunctions(profile: CpuProfile, ownOnly: boolean): HotFunction[] {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]))
  const selfUs = new Map<number, number>()
  const samples = profile.samples ?? []
  const deltas = profile.timeDeltas ?? []
  if (samples.length > 0) {
    // timeDeltas[i] is the gap before sample i, so sample i lasts until deltas[i + 1].
    for (let i = 0; i < samples.length; i++) {
      const id = samples[i] as number
      selfUs.set(id, (selfUs.get(id) ?? 0) + Math.max(0, deltas[i + 1] ?? 0))
    }
  } else {
    // Profiles without samples carry hit counts only; spread the duration evenly.
    const hits = profile.nodes.reduce((sum, node) => sum + (node.hitCount ?? 0), 0) || 1
    const perHit = (profile.endTime - profile.startTime) / hits
    for (const node of profile.nodes) selfUs.set(node.id, (node.hitCount ?? 0) * perHit)
  }
  const total = [...selfUs.values()].reduce((sum, us) => sum + us, 0) || 1
  const merged = new Map<string, HotFunction>()
  for (const [id, us] of selfUs) {
    const frame = byId.get(id)?.callFrame
    if (!frame || us === 0) continue
    const generated = frame.url.replace(/^file:\/\//, '')
    const original = generated ? originalPosition(generated, frame.lineNumber, frame.columnNumber) : undefined
    const path = original?.source ?? generated
    const line = original?.line ?? frame.lineNumber
    if (ownOnly && !OWN.test(path)) continue
    const location = path ? `${path.startsWith('/') ? relative(REPO, path) : path}:${line + 1}` : '(native)'
    const name = frame.functionName || '(anonymous)'
    const key = `${name}@${location}`
    const entry = merged.get(key) ?? { name, location, selfMs: 0, selfPct: 0 }
    entry.selfMs += us / 1000
    entry.selfPct += (us / total) * 100
    merged.set(key, entry)
  }
  return [...merged.values()].sort((a, b) => b.selfMs - a.selfMs)
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { top: { type: 'string', default: '30' }, all: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } }
})

if (positionals.length === 0) {
  console.error('Usage: bun scripts/analyze-cpuprofile.ts <file.cpuprofile...> [--top 30] [--all] [--json]')
  process.exit(1)
}

const report: Record<string, HotFunction[]> = {}
for (const file of positionals) {
  const profile = JSON.parse(readFileSync(file, 'utf8')) as CpuProfile
  report[basename(file)] = hotFunctions(profile, !values.all).slice(0, Number(values.top))
}

if (values.json) {
  console.log(JSON.stringify(report, null, 2))
} else {
  for (const [file, rows] of Object.entries(report)) {
    console.log(`\n## ${file}\n`)
    console.log('| # | function | file:line | self (ms) | self (%) |\n|---|---|---|---|---|')
    rows.forEach((row, i) => console.log(`| ${i + 1} | \`${row.name}\` | \`${row.location}\` | ${row.selfMs.toFixed(1)} | ${row.selfPct.toFixed(2)} |`))
  }
}
