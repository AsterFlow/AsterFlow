import type { ExampleSpecOptions, ExampleVerb } from '../../types/catalog'

/** Rendering context: what else was selected and the routing mode. */
export class ExampleContext {
  readonly fs: boolean
  readonly #plugins: ReadonlySet<string>

  constructor(pluginIds: Iterable<string>) {
    this.#plugins = new Set(pluginIds)
    this.fs = this.#plugins.has('fs')
  }

  has(id: string): boolean {
    return this.#plugins.has(id)
  }

  /** `export default ` with @asterflow/fs, `export const <name> = ` without it (the entry uses `.controller(name)`). */
  exportPrefix(name: string): string {
    return this.fs ? 'export default ' : `export const ${name} = `
  }

  /**
   * Start of the route chain: `new Method()` and the verb via `.type()`. With @asterflow/fs no
   * path is declared (it comes from the file); without it the path goes in the constructor (`new Method({ path })`).
   * @asterflow/openapi documents every route by itself, so no `.openapi()` is generated here.
   */
  route(verb: ExampleVerb, urlPath: string): string {
    const start = this.fs ? 'new Method()' : `new Method({ path: '${urlPath}' })`
    return `${start}\n  .type(Method.${verb})`
  }

  /** Per-route rate-limit override when @asterflow/rate-limit was selected. */
  rateLimit(options: string): string {
    return this.has('rate-limit') ? `\n  .rateLimit(${options})` : ''
  }
}

/** An example route generated for a plugin. */
export class ExampleSpec {
  readonly id: string
  readonly plugin: string | null
  readonly method: ExampleVerb
  readonly urlPath: string
  readonly exportName: string
  readonly summary: string
  readonly needs: readonly string[]
  readonly dependencies: readonly string[]
  readonly #render: (ctx: ExampleContext) => string

  constructor(options: ExampleSpecOptions) {
    this.id = options.id
    this.plugin = options.plugin
    this.method = options.method
    this.urlPath = options.urlPath
    this.exportName = options.exportName
    this.summary = options.summary
    this.needs = options.needs ?? []
    this.dependencies = options.dependencies ?? []
    this.#render = options.render
  }

  /** Path relative to the project root: `src/routes/...` with fs, `src/examples/<export>.ts` without. */
  file(ctx: ExampleContext): string {
    if (!ctx.fs) return `src/examples/${this.exportName}.ts`
    const trimmed = this.urlPath.replace(/^\/+|\/+$/g, '').replace(/:([A-Za-z_]\w*)/g, '$$$1')
    return trimmed.length === 0 ? 'src/routes/index.ts' : `src/routes/${trimmed}/index.ts`
  }

  available(ctx: ExampleContext): boolean {
    return (this.plugin === null || ctx.has(this.plugin)) && this.needs.every((id) => ctx.has(id))
  }

  render(ctx: ExampleContext): string {
    return this.#render(ctx)
  }
}
