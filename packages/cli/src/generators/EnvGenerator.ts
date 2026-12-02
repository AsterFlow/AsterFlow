import { randomBytes } from 'crypto'
import type { EnvVarSpec } from '../types/catalog'

/** Start of every placeholder secret; the generated `env.require` refuses values that begin with it. */
export const SECRET_PLACEHOLDER_PREFIX = 'change-me'

const PLACEHOLDER = `${SECRET_PLACEHOLDER_PREFIX}-to-a-random-string-of-at-least-32-bytes`

/** Generates `.env.example` (placeholders, versioned) and `.env` (random dev secrets, in .gitignore). */
export class EnvGenerator {
  readonly #random: () => string

  constructor(random: () => string = () => randomBytes(32).toString('hex')) {
    this.#random = random
  }

  example(vars: readonly EnvVarSpec[]): string {
    return this.#render(vars, (spec) => spec.secret ? PLACEHOLDER : spec.example ?? '')
  }

  local(vars: readonly EnvVarSpec[]): string {
    return this.#render(vars, (spec) => spec.secret ? this.#random() : spec.example ?? '')
  }

  /** Appends to the existing content only the missing keys (`add` mode, idempotent). */
  merge(existing: string, vars: readonly EnvVarSpec[], local: boolean): string {
    const present = new Set(existing.split('\n').map((line) => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1]).filter(Boolean))
    const missing = vars.filter((spec) => !present.has(spec.name))
    if (missing.length === 0) return existing
    const addition = local ? this.local(missing) : this.example(missing)
    return `${existing}${existing === '' || existing.endsWith('\n') ? '' : '\n'}${addition}`
  }

  #render(vars: readonly EnvVarSpec[], value: (spec: EnvVarSpec) => string): string {
    return vars.map((spec) => `# ${spec.description}\n${spec.name}=${value(spec)}\n`).join('')
  }
}
