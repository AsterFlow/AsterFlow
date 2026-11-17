import { promises as fs, type Stats } from 'node:fs'
import path from 'node:path'
import type { DotfilesPolicy } from '../types/static'

export type StaticLookup =
  | { type: 'file', path: string, stat: Stats }
  | { type: 'directory', segments: string[] }
  | { type: 'miss', segments: string[] }
  | { type: 'forbidden' }
  | { type: 'bad' }

export interface StaticFileOptions {
  index?: string[] | false
  extensions?: string[] | false
  dotfiles?: DotfilesPolicy
  followSymlinks?: boolean
}

/** Resolve um caminho da URL para um arquivo dentro do root, sem nunca sair dele. */
export class StaticFile {
  readonly root: string
  #realRoot?: Promise<string | undefined>

  constructor(root: string, readonly options: StaticFileOptions = {}) {
    this.root = path.resolve(root)
  }

  /**
   * Segmentos decodificados (uma única vez) de um caminho relativo da URL, ou
   * `undefined` para encoding inválido, NUL, barra invertida ou `..`.
   */
  static segments(rel: string): string[] | undefined {
    let decoded: string
    try {
      decoded = decodeURIComponent(rel)
    } catch {
      return undefined
    }
    if (decoded.includes('\0') || decoded.includes('\\')) return undefined
    const parts = decoded.split('/')
    if (parts.includes('..')) return undefined
    return parts.filter((part) => part !== '' && part !== '.')
  }

  /** `true` se `target` é o root ou está dentro dele. */
  static contains(root: string, target: string): boolean {
    return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
  }

  /** `realpath` do root, resolvido uma vez (`undefined` se não existe). */
  realRoot(): Promise<string | undefined> {
    return this.#realRoot ??= fs.realpath(this.root).catch(() => undefined)
  }

  async resolve(rel: string): Promise<StaticLookup> {
    const segments = StaticFile.segments(rel)
    if (!segments) return { type: 'bad' }
    if (this.options.dotfiles !== 'allow' && segments.some((part) => part.startsWith('.'))) {
      return this.options.dotfiles === 'deny' ? { type: 'forbidden' } : { type: 'miss', segments }
    }

    const target = path.resolve(this.root, ...segments)
    if (!StaticFile.contains(this.root, target)) return { type: 'bad' }
    const trailing = rel.endsWith('/')
    const stat = await StaticFile.stat(target)

    if (stat?.isDirectory()) {
      // Só redireciona/serve um diretório que tem um índice de verdade.
      for (const name of this.options.index || []) {
        const found = await this.file(path.join(target, name))
        if (found) return trailing ? found : { type: 'directory', segments }
      }
      return { type: 'miss', segments }
    }
    if (stat?.isFile()) return trailing ? { type: 'miss', segments } : (await this.checked(target, stat)) ?? { type: 'miss', segments }

    const last = segments.at(-1)
    if (!stat && !trailing && last !== undefined && path.extname(last) === '') {
      for (const ext of this.options.extensions || []) {
        const found = await this.file(`${target}.${ext}`)
        if (found) return found
      }
    }
    return { type: 'miss', segments }
  }

  /** Arquivo regular (seguindo a política de symlink) ou `undefined`. */
  async file(target: string): Promise<{ type: 'file', path: string, stat: Stats } | undefined> {
    const stat = await StaticFile.stat(target)
    return stat?.isFile() ? this.checked(target, stat) : undefined
  }

  /** Sem `followSymlinks`, o caminho real precisa continuar dentro do root real. */
  private async checked(target: string, stat: Stats): Promise<{ type: 'file', path: string, stat: Stats } | undefined> {
    if (!this.options.followSymlinks) {
      const [root, real] = await Promise.all([this.realRoot(), fs.realpath(target).catch(() => undefined)])
      if (!root || !real || !StaticFile.contains(root, real)) return undefined
    }
    return { type: 'file', path: target, stat }
  }

  static stat(target: string): Promise<Stats | undefined> {
    return fs.stat(target).catch(() => undefined)
  }
}
