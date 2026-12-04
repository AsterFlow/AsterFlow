/** Errors for code written against the 2.x builders, which would otherwise create a route nobody can reach. */
export class LegacyForm {
  static readonly #guide = 'See the migration guide: https://github.com/AsterFlow/AsterFlow/blob/main/docs/migration/2.x-to-3.0.md'

  /**
   * Checks the arguments of `new Method(...)`.
   *
   * @throws {TypeError} For `new Method('post', { ... })`, `methods` and unknown options.
   */
  static checkMethod(args: readonly unknown[]): void {
    const [options] = args
    const verb = typeof options === 'string' ? options : 'post'
    const form = `\`new Method({ path: '/users' }).type('${verb}').use(...).schema(...).handler(fn)\``
    if (typeof options === 'string' || args.length > 1) {
      throw new TypeError(`new Method('${verb}', { ... }) is the 2.x form. Use ${form}. ${LegacyForm.#guide}`)
    }
    if (typeof options === 'object' && options !== null && 'methods' in options) throw new TypeError('new Method({ methods }) is now new Method({ type }): one verb or a list, as in `.type(...)`.')
    LegacyForm.#checkOptions('Method', options, ['path', 'name', 'type', 'use', 'schema', 'query', 'params', 'handler'], form)
  }

  /**
   * Checks the arguments of `new Router(...)`.
   *
   * @throws {TypeError} For `methods`, `schema` and unknown options.
   */
  static checkRouter(args: readonly unknown[]): void {
    LegacyForm.#checkOptions('Router', args[0], ['path', 'name', 'description', 'use', 'controllers'],
      '`const users = new Router({ path: \'/users\' })` and `users.path(\'/:id\').type(\'get\').schema(...).handler(fn)` for each route')
  }

  /** Replaces a removed static factory (`Method.create`...) with an error; not part of the types. */
  static removedFactories(target: object, className: string, factories: readonly string[], form: string): void {
    for (const factory of factories) {
      Object.defineProperty(target, factory, {
        value() { throw new TypeError(`${className}.${factory}(...) was removed in 3.0. Use ${form}. ${LegacyForm.#guide}`) }
      })
    }
  }

  static #checkOptions(className: string, options: unknown, known: readonly string[], form: string): void {
    if (options === undefined) return
    if (typeof options !== 'object' || options === null) throw new TypeError(`new ${className}(...) expects an options object. Use ${form}.`)
    const unknown = Object.keys(options).filter((key) => !known.includes(key))
    if (unknown.length === 0) return
    throw new TypeError(
      `new ${className}({ ... }) does not accept ${unknown.map((key) => `\`${key}\``).join(', ')} (options: ${known.join(', ')}). Use ${form}. ${LegacyForm.#guide}`
    )
  }
}
