import { createRequire } from 'node:module'

/** The `kfg` package, as installed by the application. */
export type KfgModule = typeof import('kfg')

/**
 * Loads the application's `kfg`, only once a kfg schema is seen: applications that use
 * zod never load it. `require` comes first because validation is synchronous. A bundled
 * application may have no `node_modules` to require from, so the literal `import('kfg')`,
 * which every bundler resolves at build time, is the fallback.
 */
export class KfgLoader {
  static #module: KfgModule | undefined
  static #pending = false
  static #cause: unknown

  /** Loads `kfg` now when it can be required; otherwise starts the bundled import. */
  static preload(): void {
    if (KfgLoader.#module || KfgLoader.#pending) return
    try {
      KfgLoader.#module = KfgLoader.#require()
    } catch (error) {
      KfgLoader.#cause = error
      KfgLoader.#pending = true
      import('kfg').then(
        (loaded) => { KfgLoader.#module = loaded },
        (reason: unknown) => { KfgLoader.#cause = reason }
      )
    }
  }

  /**
   * @returns The loaded module.
   * @throws {Error} When `kfg` is not installed.
   */
  static get(): KfgModule {
    KfgLoader.preload()
    if (KfgLoader.#module) return KfgLoader.#module
    throw new Error('A kfg schema needs the "kfg" package at runtime: install it (`npm install kfg`)', { cause: KfgLoader.#cause })
  }

  /** `__filename` in the CommonJS build, `import.meta.url` in the ESM one (a bundler would replace a bare `require`). */
  static #require(): KfgModule {
    return createRequire(typeof __filename === 'string' ? __filename : import.meta.url)('kfg')
  }
}
